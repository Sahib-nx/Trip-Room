import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  fetchMyPendingInvitations,
  fetchMyTrips,
  fetchTripDetail,
  fetchTripInviteLink,
  fetchTripMembersWithProfiles,
  fetchTripPendingInvites,
  respondToInvitation,
  tripQueryKeys,
  type PendingInvitationItem,
} from './tripsApi';

export function useMyTrips(userId: string | null) {
  return useQuery({
    queryKey: userId ? tripQueryKeys.myTrips(userId) : ['trips', 'none'],
    queryFn: ({ signal }) => fetchMyTrips(userId!, signal),
    enabled: Boolean(userId),
    staleTime: 60 * 1000,
  });
}

export function useMyPendingInvitations(userId: string | null) {
  return useQuery({
    queryKey: userId
      ? tripQueryKeys.myInvitations(userId)
      : ['trip_invitations', 'mine', 'none'],
    queryFn: ({ signal }) => fetchMyPendingInvitations(userId!, signal),
    enabled: Boolean(userId),
    staleTime: 30 * 1000,
  });
}

export function useTripDetail(tripId: string | null) {
  return useQuery({
    queryKey: tripId ? tripQueryKeys.tripDetail(tripId) : ['trip', 'none'],
    queryFn: ({ signal }) => fetchTripDetail(tripId!, signal),
    enabled: Boolean(tripId),
    staleTime: 60 * 1000,
    refetchOnWindowFocus: 'always',
  });
}

export function useTripMembers(tripId: string | null) {
  return useQuery({
    queryKey: tripId ? tripQueryKeys.tripMembers(tripId) : ['trip_members', 'none'],
    queryFn: ({ signal }) => fetchTripMembersWithProfiles(tripId!, signal),
    enabled: Boolean(tripId),
    staleTime: 30 * 1000,
    refetchOnWindowFocus: 'always',
  });
}

export function useTripInviteLink(tripId: string | null) {
  return useQuery({
    queryKey: tripId ? tripQueryKeys.tripInviteLink(tripId) : ['trip_invite_link', 'none'],
    queryFn: ({ signal }) => fetchTripInviteLink(tripId!, signal),
    enabled: Boolean(tripId),
    staleTime: 30 * 1000,
  });
}

export function useTripPendingInvites(tripId: string | null) {
  return useQuery({
    queryKey: tripId
      ? tripQueryKeys.tripPendingInvites(tripId)
      : ['trip_invitations', 'trip', 'none'],
    queryFn: ({ signal }) => fetchTripPendingInvites(tripId!, signal),
    enabled: Boolean(tripId),
    staleTime: 30 * 1000,
  });
}

/**
 * Optimistically removes an invitation on Accept/Decline and rolls back on error.
 */
export function useRespondToInvitation(userId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: respondToInvitation,
    onMutate: async (vars) => {
      if (!userId) return { previous: undefined };
      const key = tripQueryKeys.myInvitations(userId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<PendingInvitationItem[]>(key);
      queryClient.setQueryData<PendingInvitationItem[]>(key, (old) =>
        (old ?? []).filter((inv) => inv.id !== vars.invitationId)
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (userId && context?.previous) {
        queryClient.setQueryData(tripQueryKeys.myInvitations(userId), context.previous);
      }
    },
    onSuccess: () => {
      if (!userId) return;
      void queryClient.invalidateQueries({ queryKey: tripQueryKeys.myInvitations(userId) });
      void queryClient.invalidateQueries({ queryKey: tripQueryKeys.myTrips(userId) });
    },
  });
}
