import { Platform } from 'react-native';

const PENDING_INVITE_KEY = 'triproom:pending_invite_token:v1';

function ensureStorage(): void {
  if (Platform.OS !== 'web') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('expo-sqlite/localStorage/install');
  }
}

/**
 * Remembers an invite link token when opened before signing in or finishing onboarding,
 * so the user is brought straight back to the invite once their account is ready.
 */
export function savePendingInviteToken(token: string): void {
  const cleaned = token.trim();
  if (!cleaned) return;
  try {
    ensureStorage();
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PENDING_INVITE_KEY, cleaned);
    }
  } catch {
    // Non-fatal.
  }
}

export function getPendingInviteToken(): string | null {
  try {
    ensureStorage();
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(PENDING_INVITE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function clearPendingInviteToken(): void {
  try {
    ensureStorage();
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(PENDING_INVITE_KEY);
    }
  } catch {
    // Non-fatal.
  }
}
