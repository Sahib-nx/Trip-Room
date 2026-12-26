import { AppError, normalizeError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import type {
  ProfileRow,
  TripInvitationRow,
  TripInviteLinkRow,
  TripMemberRole,
  TripRow,
  TripSplitStyle,
  TripType,
  UserSearchResult,
} from '@/types/database';
import {
  normalizeInviteCode,
  USERNAME_SEARCH_MIN_LENGTH,
  type InviteExpiryHours,
} from './validation';

const TRIP_COLUMNS =
  'id, name, trip_type, start_date, end_date, created_by, split_style, ended_at, ended_by, created_at, updated_at';
const INVITE_LINK_COLUMNS = 'trip_id, token, short_code, expires_at, created_by, updated_at';

export interface TripMemberPreview {
  userId: string;
  displayName: string;
  avatarPath: string | null;
}

export interface MyTripListItem extends TripRow {
  myRole: TripMemberRole;
  /** Optional so older persisted query caches render cleanly without migration. */
  memberCount?: number;
  memberPreviews?: TripMemberPreview[];
}

export interface PendingInvitationItem {
  id: string;
  trip_id: string;
  inviter_id: string;
  created_at: string;
  tripName: string;
  tripType: TripType;
  startDate: string;
  endDate: string;
  inviterName: string;
  inviterUsername: string;
}

export interface TripMemberView {
  trip_id: string;
  user_id: string;
  role: TripMemberRole;
  joined_at: string;
  username: string;
  display_name: string;
  avatar_path: string | null;
  upi_id: string | null;
}

export type InvitePreviewResult =
  | {
      ok: true;
      tripId: string;
      name: string;
      tripType: TripType;
      startDate: string;
      endDate: string;
      expiresAt: string;
      memberCount: number;
      alreadyMember: boolean;
    }
  | {
      ok: false;
      errorCode: 'INVALID_INVITE' | 'EXPIRED';
      message: string;
    };

export type JoinTripResult =
  | { ok: true; tripId: string }
  | {
      ok: false;
      errorCode: 'INVALID_CODE' | 'INVALID_INVITE' | 'EXPIRED' | 'RATE_LIMITED' | 'NOT_AUTHENTICATED';
      remainingAttempts?: number;
      message: string;
    };

export const tripQueryKeys = {
  myTrips: (userId: string) => ['trips', userId] as const,
  myInvitations: (userId: string) => ['trip_invitations', 'mine', userId] as const,
  tripDetail: (tripId: string) => ['trip', tripId] as const,
  tripMembers: (tripId: string) => ['trip_members', tripId] as const,
  tripInviteLink: (tripId: string) => ['trip_invite_link', tripId] as const,
  tripPendingInvites: (tripId: string) => ['trip_invitations', 'trip', tripId] as const,
};

function requireClient() {
  if (!supabase) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Supabase is not configured yet.',
      retryable: false,
    });
  }
  return supabase;
}

export async function fetchMyTrips(userId: string, signal?: AbortSignal): Promise<MyTripListItem[]> {
  const client = requireClient();

  // Single PostgREST embedded join (trip_members -> trips) eliminates the 2-step waterfall.
  // Returns the exact same MyTripListItem[] shape so older persisted caches stay compatible.
  let query = client
    .from('trip_members')
    .select(`role, trips (${TRIP_COLUMNS})`)
    .eq('user_id', userId);
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw normalizeError(error);
  if (!data || data.length === 0) return [];

  const items: MyTripListItem[] = [];
  for (const row of data) {
    const joined = Array.isArray(row.trips) ? row.trips[0] : row.trips;
    if (!joined) continue;
    items.push({
      ...joined,
      myRole: row.role ?? 'member',
    });
  }

  // Enrich with batched member counts & up to 3 avatar previews (no N+1, no UPI IDs).
  // Best-effort: trips still render even if this enrichment call fails or on old caches.
  const tripIds = items.map((t) => t.id);
  if (tripIds.length > 0) {
    try {
      let membersQ = client
        .from('trip_members')
        .select('trip_id, user_id, joined_at')
        .in('trip_id', tripIds)
        .order('joined_at', { ascending: true });
      if (signal) membersQ = membersQ.abortSignal(signal);

      const { data: memberRows } = await membersQ;
      if (memberRows && memberRows.length > 0) {
        const previewUserIds = new Set<string>();
        const byTrip = new Map<string, { count: number; userIds: string[] }>();

        for (const m of memberRows) {
          let entry = byTrip.get(m.trip_id);
          if (!entry) {
            entry = { count: 0, userIds: [] };
            byTrip.set(m.trip_id, entry);
          }
          entry.count += 1;
          if (entry.userIds.length < 3) {
            entry.userIds.push(m.user_id);
            previewUserIds.add(m.user_id);
          }
        }

        let profileMap = new Map<string, { display_name: string; avatar_path: string | null }>();
        if (previewUserIds.size > 0) {
          let profilesQ = client
            .from('profiles')
            .select('id, display_name, avatar_path')
            .in('id', [...previewUserIds]);
          if (signal) profilesQ = profilesQ.abortSignal(signal);

          const { data: profileRows } = await profilesQ;
          if (profileRows) {
            profileMap = new Map(
              profileRows.map((p) => [
                p.id,
                { display_name: p.display_name, avatar_path: p.avatar_path },
              ])
            );
          }
        }

        for (const item of items) {
          const entry = byTrip.get(item.id);
          if (!entry) continue;
          item.memberCount = entry.count;
          item.memberPreviews = entry.userIds.map((uid) => {
            const p = profileMap.get(uid);
            return {
              userId: uid,
              displayName: p?.display_name ?? 'Member',
              avatarPath: p?.avatar_path ?? null,
            };
          });
        }
      }
    } catch {
      // Keep trip list intact if enrichment fails or is aborted.
    }
  }

  return items.sort((a, b) =>
    a.start_date < b.start_date ? 1 : a.start_date > b.start_date ? -1 : 0
  );
}

export async function fetchMyPendingInvitations(
  userId: string,
  signal?: AbortSignal
): Promise<PendingInvitationItem[]> {
  const client = requireClient();

  let invQuery = client
    .from('trip_invitations')
    .select('id, trip_id, inviter_id, created_at')
    .eq('invitee_id', userId)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });
  if (signal) invQuery = invQuery.abortSignal(signal);

  const { data: invRows, error: invError } = await invQuery;
  if (invError) throw normalizeError(invError);
  if (!invRows || invRows.length === 0) return [];

  const inviterIds = [...new Set(invRows.map((r) => r.inviter_id))];
  const tripIds = [...new Set(invRows.map((r) => r.trip_id))];

  let profilesQuery = client
    .from('profiles')
    .select('id, username, display_name')
    .in('id', inviterIds);
  if (signal) profilesQuery = profilesQuery.abortSignal(signal);

  let previewsQuery = client
    .from('trips')
    .select('id, name, trip_type, start_date, end_date')
    .in('id', tripIds);
  if (signal) previewsQuery = previewsQuery.abortSignal(signal);

  // Fetch in parallel (no waterfall!). Note: invitee may not be a member of trip yet,
  // so trip info falls back cleanly if RLS hides it until joined.
  const [profilesRes, tripsRes] = await Promise.all([profilesQuery, previewsQuery]);
  if (profilesRes.error) throw normalizeError(profilesRes.error);

  const profileMap = new Map(
    (profilesRes.data ?? []).map((p) => [p.id, p])
  );
  const tripMap = new Map(
    (tripsRes.data ?? []).map((t) => [t.id, t])
  );

  return invRows.map((row) => {
    const inviter = profileMap.get(row.inviter_id);
    const trip = tripMap.get(row.trip_id);
    return {
      id: row.id,
      trip_id: row.trip_id,
      inviter_id: row.inviter_id,
      created_at: row.created_at,
      tripName: trip?.name ?? 'Trip invitation',
      tripType: trip?.trip_type ?? 'trip',
      startDate: trip?.start_date ?? '',
      endDate: trip?.end_date ?? '',
      inviterName: inviter?.display_name ?? 'A friend',
      inviterUsername: inviter?.username ?? '',
    };
  });
}

export async function fetchTripDetail(tripId: string, signal?: AbortSignal): Promise<TripRow> {
  const client = requireClient();
  let query = client.from('trips').select(TRIP_COLUMNS).eq('id', tripId);
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query.single();
  if (error) throw normalizeError(error);
  return data;
}

export async function fetchTripMembersWithProfiles(
  tripId: string,
  signal?: AbortSignal
): Promise<TripMemberView[]> {
  const client = requireClient();

  let membersQuery = client
    .from('trip_members')
    .select('trip_id, user_id, role, joined_at')
    .eq('trip_id', tripId)
    .order('joined_at', { ascending: true });
  if (signal) membersQuery = membersQuery.abortSignal(signal);

  const { data: members, error: membersError } = await membersQuery;
  if (membersError) throw normalizeError(membersError);
  if (!members || members.length === 0) return [];

  const userIds = members.map((m) => m.user_id);

  let profilesQuery = client
    .from('profiles')
    .select('id, username, display_name, avatar_path')
    .in('id', userIds);
  if (signal) profilesQuery = profilesQuery.abortSignal(signal);

  let upiQuery = client
    .from('user_private_details')
    .select('user_id, upi_id')
    .in('user_id', userIds);
  if (signal) upiQuery = upiQuery.abortSignal(signal);

  // Parallel fetch — RLS guarantees UPI IDs are returned ONLY for shared-trip members!
  const [profilesRes, upiRes] = await Promise.all([profilesQuery, upiQuery]);
  if (profilesRes.error) throw normalizeError(profilesRes.error);

  const profileMap = new Map<string, Pick<ProfileRow, 'id' | 'username' | 'display_name' | 'avatar_path'>>(
    (profilesRes.data ?? []).map((p) => [p.id, p])
  );
  const upiMap = new Map<string, string | null>(
    (upiRes.data ?? []).map((u) => [u.user_id, u.upi_id])
  );

  return members.map((member) => {
    const profile = profileMap.get(member.user_id);
    return {
      ...member,
      username: profile?.username ?? 'member',
      display_name: profile?.display_name ?? 'Member',
      avatar_path: profile?.avatar_path ?? null,
      upi_id: upiMap.get(member.user_id) ?? null,
    };
  });
}

export async function fetchTripPendingInvites(
  tripId: string,
  signal?: AbortSignal
): Promise<(Pick<TripInvitationRow, 'id' | 'invitee_id' | 'created_at'> & { username: string; display_name: string })[]> {
  const client = requireClient();

  let query = client
    .from('trip_invitations')
    .select('id, invitee_id, created_at')
    .eq('trip_id', tripId)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });
  if (signal) query = query.abortSignal(signal);

  const { data: invites, error } = await query;
  if (error) throw normalizeError(error);
  if (!invites || invites.length === 0) return [];

  const inviteeIds = invites.map((i) => i.invitee_id);
  let pQuery = client.from('profiles').select('id, username, display_name').in('id', inviteeIds);
  if (signal) pQuery = pQuery.abortSignal(signal);
  const { data: profiles } = await pQuery;
  const pMap = new Map((profiles ?? []).map((p) => [p.id, p]));

  return invites.map((inv) => ({
    ...inv,
    username: pMap.get(inv.invitee_id)?.username ?? 'user',
    display_name: pMap.get(inv.invitee_id)?.display_name ?? 'Invited user',
  }));
}

export async function fetchTripInviteLink(
  tripId: string,
  signal?: AbortSignal
): Promise<TripInviteLinkRow | null> {
  const client = requireClient();
  let query = client
    .from('trip_invite_links')
    .select(INVITE_LINK_COLUMNS)
    .eq('trip_id', tripId);
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query.maybeSingle();
  if (error) throw normalizeError(error);
  return data;
}

export async function createTrip(input: {
  name: string;
  tripType: TripType;
  startDate: string;
  endDate: string;
  splitStyle?: TripSplitStyle;
  isOffline: boolean;
}): Promise<TripRow> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to create a trip.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('create_trip', {
    p_name: input.name.trim(),
    p_trip_type: input.tripType,
    p_start_date: input.startDate.trim(),
    p_end_date: input.endDate.trim(),
    p_split_style: input.splitStyle ?? 'equal_all',
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return data;
}

export type SetSplitStyleResult =
  | {
      ok: true;
      trip: TripRow;
      recomputedCount: number;
      skippedCustomCount: number;
      skippedPersonalCount: number;
      skippedDepartedCount: number;
    }
  | { ok: false; errorCode: string; message: string };

export async function setTripSplitStyle(input: {
  tripId: string;
  splitStyle: TripSplitStyle;
  isOffline: boolean;
}): Promise<SetSplitStyleResult> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to change the split style.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('set_trip_split_style', {
    p_trip_id: input.tripId,
    p_split_style: input.splitStyle,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });

  const obj = data as Record<string, unknown> | null;
  if (obj && obj.ok === true && obj.trip) {
    const stats = (obj.stats as Record<string, unknown> | undefined) ?? {};
    return {
      ok: true,
      trip: obj.trip as TripRow,
      recomputedCount: Number(stats.recomputed_count ?? 0),
      skippedCustomCount: Number(stats.skipped_custom_count ?? 0),
      skippedPersonalCount: Number(stats.skipped_personal_count ?? 0),
      skippedDepartedCount: Number(stats.skipped_departed_count ?? 0),
    };
  }

  const code = String(obj?.error_code ?? 'UNKNOWN');
  const message =
    code === 'TRIP_ENDED'
      ? 'This trip has ended. Reopen it before changing the split style.'
      : code === 'NOT_TRIP_ADMIN'
        ? 'Only trip admins can change the split style.'
        : 'Could not update the split style. Please try again.';
  return { ok: false, errorCode: code, message };
}

export async function searchUsersByUsername(
  prefix: string,
  signal?: AbortSignal
): Promise<UserSearchResult[]> {
  const cleaned = prefix.trim().toLowerCase();
  if (cleaned.length < USERNAME_SEARCH_MIN_LENGTH) return [];

  const client = requireClient();
  let query = client.rpc('search_users_by_username', { p_prefix: cleaned });
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query;
  if (error) throw normalizeError(error);
  return data ?? [];
}

export async function sendTripInvitation(input: {
  tripId: string;
  inviterId: string;
  inviteeId: string;
  isOffline: boolean;
}): Promise<void> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to send an invitation.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { error } = await client.from('trip_invitations').insert({
    trip_id: input.tripId,
    inviter_id: input.inviterId,
    invitee_id: input.inviteeId,
    status: 'pending',
  });
  if (error) {
    if (error.code === '23505') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage: 'This user already has a pending invitation.',
        retryable: false,
        cause: error,
      });
    }
    throw normalizeError(error, { isOffline: input.isOffline });
  }
}

export async function cancelTripInvitation(invitationId: string): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from('trip_invitations')
    .update({ status: 'cancelled' })
    .eq('id', invitationId);
  if (error) throw normalizeError(error);
}

export async function respondToInvitation(input: {
  invitationId: string;
  accept: boolean;
  isOffline: boolean;
}): Promise<string> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to respond to this invitation.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('respond_to_trip_invitation', {
    p_invitation_id: input.invitationId,
    p_accept: input.accept,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return data;
}

export async function resetTripInviteLink(input: {
  tripId: string;
  expiresInHours: InviteExpiryHours;
  isOffline: boolean;
}): Promise<TripInviteLinkRow> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to reset the invite link.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('reset_trip_invite_link', {
    p_trip_id: input.tripId,
    p_expires_in_hours: input.expiresInHours,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return data;
}

export async function getInvitePreviewByToken(
  token: string,
  signal?: AbortSignal
): Promise<InvitePreviewResult> {
  const client = requireClient();
  let query = client.rpc('get_invite_preview_by_token', { p_token: token.trim() });
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query;
  if (error) throw normalizeError(error);

  const obj = data as Record<string, unknown> | null;
  if (!obj || obj.ok !== true) {
    const code = obj?.error_code === 'EXPIRED' ? 'EXPIRED' : 'INVALID_INVITE';
    return {
      ok: false,
      errorCode: code,
      message:
        code === 'EXPIRED'
          ? 'This invite link has expired. Ask a trip admin for a new one.'
          : 'This invite link is invalid or was reset.',
    };
  }

  return {
    ok: true,
    tripId: String(obj.trip_id),
    name: String(obj.name),
    tripType: obj.trip_type as TripType,
    startDate: String(obj.start_date),
    endDate: String(obj.end_date),
    expiresAt: String(obj.expires_at),
    memberCount: Number(obj.member_count ?? 1),
    alreadyMember: Boolean(obj.already_member),
  };
}

function parseJoinResult(data: unknown): JoinTripResult {
  const obj = data as Record<string, unknown> | null;
  if (obj && obj.ok === true && typeof obj.trip_id === 'string') {
    return { ok: true, tripId: obj.trip_id };
  }

  const code = String(obj?.error_code ?? 'INVALID_CODE');
  const remaining =
    typeof obj?.remaining_attempts === 'number' ? obj.remaining_attempts : undefined;

  if (code === 'RATE_LIMITED') {
    return {
      ok: false,
      errorCode: 'RATE_LIMITED',
      remainingAttempts: 0,
      message: 'Too many wrong attempts. Please wait 15 minutes and try again.',
    };
  }
  if (code === 'EXPIRED') {
    return {
      ok: false,
      errorCode: 'EXPIRED',
      remainingAttempts: remaining,
      message: 'This invite has expired. Ask a trip admin to reset it.',
    };
  }
  if (code === 'NOT_AUTHENTICATED') {
    return {
      ok: false,
      errorCode: 'NOT_AUTHENTICATED',
      message: 'Sign in to join this trip.',
    };
  }
  if (code === 'INVALID_INVITE') {
    return {
      ok: false,
      errorCode: 'INVALID_INVITE',
      message: 'This invite link is invalid or was reset.',
    };
  }
  return {
    ok: false,
    errorCode: 'INVALID_CODE',
    remainingAttempts: remaining,
    message:
      remaining !== undefined
        ? `Invalid invite code. ${remaining} attempt${remaining === 1 ? '' : 's'} left before a 15-minute cooldown.`
        : 'Invalid invite code. Check the characters and try again.',
  };
}

export async function joinTripByToken(token: string, isOffline: boolean): Promise<JoinTripResult> {
  if (isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to join this trip.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('join_trip_by_invite_token', {
    p_token: token.trim(),
  });
  if (error) throw normalizeError(error, { isOffline });
  return parseJoinResult(data);
}

export async function joinTripByCode(code: string, isOffline: boolean): Promise<JoinTripResult> {
  if (isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to join with a code.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('join_trip_by_invite_code', {
    p_code: normalizeInviteCode(code),
  });
  if (error) throw normalizeError(error, { isOffline });
  return parseJoinResult(data);
}

export async function promoteMemberToAdmin(input: {
  tripId: string;
  userId: string;
  isOffline: boolean;
}): Promise<void> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to make this member an admin.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { error } = await client.rpc('promote_trip_member_to_admin', {
    p_trip_id: input.tripId,
    p_user_id: input.userId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
}

export async function removeTripMember(input: {
  tripId: string;
  userId: string;
  isOffline: boolean;
}): Promise<{ inviteLink: TripInviteLinkRow }> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to remove this member.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('remove_trip_member', {
    p_trip_id: input.tripId,
    p_user_id: input.userId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });

  const obj = data as Record<string, unknown> | null;
  if (!obj || obj.ok !== true || !obj.invite_link) {
    const code = String(obj?.error_code ?? '');
    if (code === 'PENDING_SETTLEMENTS') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'Cannot remove this member while they have a pending payment awaiting confirmation.',
        retryable: false,
      });
    }
    if (code === 'NON_ZERO_BALANCE') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'Cannot remove this member until their balance is settled to ₹0.00.',
        retryable: false,
      });
    }
    if (code === 'HAS_FINANCE_RECORDS') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'Cannot remove this member because they appear in a trip expense, split, or kitty entry (including deleted entries).',
        retryable: false,
      });
    }
    if (code === 'CANNOT_REMOVE_ADMIN') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage: 'Admins cannot remove another admin.',
        retryable: false,
      });
    }
    if (code === 'NOT_TRIP_ADMIN') {
      throw new AppError({
        kind: 'http',
        status: 403,
        userMessage: 'Only trip admins can remove members.',
        retryable: false,
      });
    }
    if (code === 'MEMBER_NOT_FOUND') {
      throw new AppError({
        kind: 'http',
        status: 404,
        userMessage: 'This person is no longer a member of the trip.',
        retryable: false,
      });
    }
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Could not remove this member. Please try again.',
      retryable: false,
    });
  }

  return { inviteLink: obj.invite_link as TripInviteLinkRow };
}

export async function leaveTrip(input: {
  tripId: string;
  isOffline: boolean;
}): Promise<{ tripDeleted: boolean }> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to leave this trip.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('leave_trip', {
    p_trip_id: input.tripId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });

  const obj = data as Record<string, unknown> | null;
  if (!obj || obj.ok !== true) {
    const code = String(obj?.error_code ?? '');
    if (code === 'SOLE_ADMIN') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage: 'Make another member an admin before leaving this trip.',
        retryable: false,
      });
    }
    if (code === 'PENDING_SETTLEMENTS') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'Confirm, reject, or cancel your pending payments before leaving this trip.',
        retryable: false,
      });
    }
    if (code === 'NON_ZERO_BALANCE') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage: 'Settle your balance to ₹0.00 before leaving this trip.',
        retryable: false,
      });
    }
    if (code === 'PENDING_SETTLEMENTS') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'Cannot remove this member while they have a pending payment awaiting confirmation.',
        retryable: false,
      });
    }
    if (code === 'NON_ZERO_BALANCE') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'Cannot remove this member until their balance is settled to ₹0.00.',
        retryable: false,
      });
    }
    if (code === 'HAS_FINANCE_RECORDS') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'You cannot leave yet because you appear in a trip expense, split, or kitty entry (including deleted entries that can be restored). Settlement arrives in Phase 5.',
        retryable: false,
      });
    }
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Could not leave this trip right now. Please try again.',
      retryable: false,
    });
  }

  return { tripDeleted: Boolean(obj.trip_deleted) };
}

export async function deleteTrip(input: {
  tripId: string;
  isOffline: boolean;
}): Promise<void> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to delete this trip.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('delete_trip', {
    p_trip_id: input.tripId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });

  const obj = data as Record<string, unknown> | null;
  if (!obj || obj.ok !== true) {
    const code = String(obj?.error_code ?? '');
    if (code === 'NOT_TRIP_ADMIN') {
      throw new AppError({
        kind: 'http',
        status: 403,
        userMessage: 'Only trip admins can delete this trip.',
        retryable: false,
      });
    }
    if (code === 'PENDING_SETTLEMENTS') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'Confirm, reject, or cancel all pending payments before deleting this trip.',
        retryable: false,
      });
    }
    if (code === 'UNSETTLED_BALANCES') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'Settle all member balances to ₹0.00 before deleting this trip.',
        retryable: false,
      });
    }
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Could not delete this trip right now. Please try again.',
      retryable: false,
    });
  }
}

export async function transferAdminAndLeaveTrip(input: {
  tripId: string;
  newAdminId: string;
  isOffline: boolean;
}): Promise<void> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to transfer admin and leave.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('transfer_admin_and_leave_trip', {
    p_trip_id: input.tripId,
    p_new_admin_id: input.newAdminId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });

  const obj = data as Record<string, unknown> | null;
  if (!obj || obj.ok !== true) {
    const code = String(obj?.error_code ?? '');
    if (code === 'PENDING_SETTLEMENTS') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage:
          'Confirm, reject, or cancel your pending payments before leaving this trip.',
        retryable: false,
      });
    }
    if (code === 'NON_ZERO_BALANCE') {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage: 'Settle your balance to ₹0.00 before leaving this trip.',
        retryable: false,
      });
    }
    if (code === 'NEW_ADMIN_NOT_MEMBER' || code === 'INVALID_NEW_ADMIN') {
      throw new AppError({
        kind: 'http',
        status: 400,
        userMessage: 'Choose a current member to become the new admin.',
        retryable: false,
      });
    }
    if (code === 'NOT_TRIP_ADMIN') {
      throw new AppError({
        kind: 'http',
        status: 403,
        userMessage: 'Only trip admins can transfer the admin role.',
        retryable: false,
      });
    }
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Could not transfer admin and leave right now. Please try again.',
      retryable: false,
    });
  }
}
