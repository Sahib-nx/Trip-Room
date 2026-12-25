export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;
export const DISPLAY_NAME_MAX_LENGTH = 50;
export const UPI_MAX_LENGTH = 100;

const USERNAME_REGEX = /^[a-z0-9_]+$/;
const UPI_REGEX = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateUsername(raw: string): string | null {
  const value = normalizeUsername(raw);
  if (!value) {
    return 'Enter a username.';
  }
  if (value.length < USERNAME_MIN_LENGTH || value.length > USERNAME_MAX_LENGTH) {
    return `Username must be ${USERNAME_MIN_LENGTH} to ${USERNAME_MAX_LENGTH} characters.`;
  }
  if (!USERNAME_REGEX.test(value)) {
    return 'Use only lowercase letters (a-z), numbers (0-9), and underscores (_).';
  }
  return null;
}

export function validateDisplayName(raw: string): string | null {
  const value = raw.trim();
  if (!value) {
    return 'Enter your display name.';
  }
  if (value.length > DISPLAY_NAME_MAX_LENGTH) {
    return `Display name must be ${DISPLAY_NAME_MAX_LENGTH} characters or fewer.`;
  }
  return null;
}

export function normalizeUpiId(raw: string): string | null {
  const value = raw.trim();
  return value ? value : null;
}

export function validateUpiId(raw: string): string | null {
  const value = normalizeUpiId(raw);
  if (value === null) {
    return null; // Optional field
  }
  if (value.length < 5 || value.length > UPI_MAX_LENGTH || !UPI_REGEX.test(value)) {
    return 'Enter a valid UPI ID (for example: name@okhdfcbank), or leave it blank.';
  }
  return null;
}
