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

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * Returns today's date in the device's LOCAL timezone as YYYY-MM-DD.
 * Avoids `toISOString().slice(0, 10)` which returns yesterday between 00:00 and 05:29 IST.
 */
export function getLocalTodayIso(now: Date = new Date()): string {
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Formats a YYYY-MM-DD date string purely from its parts (zero UTC timezone shift),
 * e.g. "2026-12-26" -> "26 Dec 2026".
 */
export function formatIsoDate(raw: string): string {
  const match = raw.trim().match(DATE_REGEX);
  if (!match) return raw;
  const year = match[1];
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthLabel = SHORT_MONTHS[monthIndex];
  if (!monthLabel) return raw;
  return `${day} ${monthLabel} ${year}`;
}

/**
 * Formats a UTC timestamptz string as a local calendar date, e.g. "26 Dec 2026".
 */
export function formatLocalDateFromTimestamp(timestamp: string): string {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return timestamp;
  return formatIsoDate(getLocalTodayIso(d));
}

export function formatDateRange(startDate: string, endDate: string): string {
  const startMatch = startDate.trim().match(DATE_REGEX);
  const endMatch = endDate.trim().match(DATE_REGEX);
  if (!startMatch || !endMatch) {
    return startDate === endDate ? startDate : `${startDate} – ${endDate}`;
  }

  const sYear = startMatch[1];
  const sMonth = SHORT_MONTHS[Number(startMatch[2]) - 1];
  const sDay = Number(startMatch[3]);
  const eYear = endMatch[1];
  const eMonth = SHORT_MONTHS[Number(endMatch[2]) - 1];
  const eDay = Number(endMatch[3]);

  if (!sMonth || !eMonth) {
    return startDate === endDate ? startDate : `${startDate} – ${endDate}`;
  }
  if (startDate.trim() === endDate.trim()) {
    return `${sDay} ${sMonth} ${sYear}`;
  }
  if (sYear === eYear) {
    return `${sDay} ${sMonth} – ${eDay} ${eMonth} ${eYear}`;
  }
  return `${sDay} ${sMonth} ${sYear} – ${eDay} ${eMonth} ${eYear}`;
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
