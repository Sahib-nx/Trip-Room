export type SupabaseEnvStatus =
  | {
      status: 'configured';
      url: string;
      publishableKey: string;
    }
  | {
      status: 'missing';
      missingKeys: readonly string[];
      message: string;
    }
  | {
      status: 'invalid';
      invalidKeys: readonly string[];
      message: string;
    };

export type GoogleAuthEnvStatus =
  | {
      status: 'configured';
      webClientId: string;
    }
  | {
      status: 'missing';
      message: string;
    };

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function looksLikePlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  return (
    lower.includes('your-project-ref') ||
    lower.includes('your_key_here') ||
    lower.includes('your-web-client-id') ||
    lower.includes('placeholder')
  );
}

/**
 * Safely reads and validates public Supabase env vars without crashing.
 * Static process.env references are required so Expo inlines them at build time.
 */
export function getSupabaseEnvStatus(): SupabaseEnvStatus {
  const rawUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() ?? '';
  const rawKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';

  const missingKeys: string[] = [];
  if (!rawUrl) missingKeys.push('EXPO_PUBLIC_SUPABASE_URL');
  if (!rawKey) missingKeys.push('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY');

  if (missingKeys.length > 0) {
    return {
      status: 'missing',
      missingKeys,
      message: `Add ${missingKeys.join(' and ')} to your .env file to connect Supabase.`,
    };
  }

  const invalidKeys: string[] = [];
  if (looksLikePlaceholder(rawUrl) || !isValidHttpUrl(rawUrl)) {
    invalidKeys.push('EXPO_PUBLIC_SUPABASE_URL');
  }
  if (
    looksLikePlaceholder(rawKey) ||
    rawKey.startsWith('sb_secret_') ||
    rawKey.toLowerCase().includes('service_role')
  ) {
    invalidKeys.push('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
  }

  if (invalidKeys.length > 0) {
    const secretDetected =
      rawKey.startsWith('sb_secret_') || rawKey.toLowerCase().includes('service_role');
    return {
      status: 'invalid',
      invalidKeys,
      message: secretDetected
        ? 'A secret/service-role key was detected. Replace it with your EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY.'
        : `Check the format of ${invalidKeys.join(' and ')} in your .env file.`,
    };
  }

  return {
    status: 'configured',
    url: rawUrl,
    publishableKey: rawKey,
  };
}

export function getGoogleAuthEnvStatus(): GoogleAuthEnvStatus {
  const rawClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() ?? '';
  if (!rawClientId || looksLikePlaceholder(rawClientId)) {
    return {
      status: 'missing',
      message: 'Add EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID to your .env file to enable Google sign-in.',
    };
  }
  return {
    status: 'configured',
    webClientId: rawClientId,
  };
}

export const supabaseEnv = getSupabaseEnvStatus();
export const googleAuthEnv = getGoogleAuthEnvStatus();
