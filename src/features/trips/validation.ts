import type { TripType } from '@/types/database';

export const TRIP_NAME_MAX_LENGTH = 80;
export const INVITE_CODE_LENGTH = 8;
export const USERNAME_SEARCH_MIN_LENGTH = 3;
export const APK_LATEST_RELEASE_URL =
  'https://github.com/Sahib-nx/Trip-Room/releases/latest';

export const INVITE_EXPIRY_OPTIONS = [
  { hours: 24, label: '24 hours' },
  { hours: 168, label: '7 days' },
] as const;

export type InviteExpiryHours = (typeof INVITE_EXPIRY_OPTIONS)[number]['hours'];

const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const INVITE_CODE_REGEX = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;

export function validateTripName(raw: string): string | null {
  const value = raw.trim();
  if (!value) return 'Enter a trip name.';
  if (value.length > TRIP_NAME_MAX_LENGTH) {
    return `Trip name must be ${TRIP_NAME_MAX_LENGTH} characters or fewer.`;
  }
  return null;
}

export function isValidIsoDate(raw: string): boolean {
  const match = raw.trim().match(DATE_REGEX);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function validateTripDate(raw: string, label: string): string | null {
  if (!raw.trim()) return `Enter a ${label.toLowerCase()} (YYYY-MM-DD).`;
  if (!isValidIsoDate(raw)) return `Use YYYY-MM-DD format for ${label.toLowerCase()}.`;
  return null;
}

export function validateTripDateRange(startDate: string, endDate: string): string | null {
  const sErr = validateTripDate(startDate, 'Start date');
  if (sErr) return sErr;
  const eErr = validateTripDate(endDate, 'End date');
  if (eErr) return eErr;
  if (endDate.trim() < startDate.trim()) {
    return 'End date cannot be earlier than start date.';
  }
  return null;
}

export function normalizeInviteCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatInviteCode(raw: string): string {
  const clean = normalizeInviteCode(raw);
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
}

export function validateInviteCode(raw: string): string | null {
  const clean = normalizeInviteCode(raw);
  if (!clean) return 'Enter the 8-character invite code.';
  if (clean.length !== INVITE_CODE_LENGTH) {
    return 'Invite code must be 8 characters.';
  }
  if (!INVITE_CODE_REGEX.test(clean)) {
    return 'That invite code has invalid characters (no 0, O, 1, or I).';
  }
  return null;
}

export function formatTripType(type: TripType): string {
  if (type === 'trek') return 'Trek';
  if (type === 'camp') return 'Camp';
  return 'Trip';
}

export function formatDateRange(startDate: string, endDate: string): string {
  if (startDate === endDate) return startDate;
  return `${startDate} → ${endDate}`;
}

export function buildInviteDeepLink(token: string): string {
  return `triproom://invite/${encodeURIComponent(token)}`;
}

export function buildInviteShareMessage(input: {
  tripName: string;
  token: string;
  shortCode: string;
  expiresAt: string;
}): string {
  const deepLink = buildInviteDeepLink(input.token);
  const formattedCode = formatInviteCode(input.shortCode);
  const expiryDate = new Date(input.expiresAt).toLocaleString();
  return [
    `Join "${input.tripName}" on Trip Room!`,
    '',
    `Invite link: ${deepLink}`,
    `Invite code: ${formattedCode}`,
    `Expires: ${expiryDate}`,
    '',
    `Don't have Trip Room yet? Download the latest Android APK:`,
    APK_LATEST_RELEASE_URL,
  ].join('\n');
}
