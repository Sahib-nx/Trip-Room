import { useState } from 'react';
import { Redirect } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { signInWithGoogle } from '@/features/auth/googleAuth';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { googleAuthEnv, supabaseEnv } from '@/lib/env';
import { normalizeError } from '@/lib/errors';

export default function SignInScreen() {
  const { session, isInitializing } = useAuth();
  const { colors } = useAppTheme();
  const network = useNetworkStatus();
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!isInitializing && session) {
    return <Redirect href="/" />;
  }

  const supabaseReady = supabaseEnv.status === 'configured';
  const googleReady = googleAuthEnv.status === 'configured';
  const canSignIn = supabaseReady && googleReady && !network.isOffline;

  async function handleGoogleSignIn() {
    if (isSigningIn) return;
    setErrorMessage(null);
    setIsSigningIn(true);
    try {
      await signInWithGoogle({ isOffline: network.isOffline });
      // AuthProvider's onAuthStateChange updates session and redirects to `/`.
    } catch (error) {
      setErrorMessage(normalizeError(error, { isOffline: network.isOffline }).userMessage);
    } finally {
      setIsSigningIn(false);
    }
  }

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'bottom', 'left', 'right']}
    >
      <ScrollView
        className="flex-1 bg-background"
        contentContainerClassName="mx-auto flex-grow w-full max-w-md justify-center px-4 py-8 gap-6"
      >
        <View className="gap-2">
          <View
            accessible={false}
            className="h-12 w-12 items-center justify-center rounded-xl bg-primary"
          >
            <Text className="text-lg font-bold text-primary-foreground">TR</Text>
          </View>
          <Text variant="title">Trip Room</Text>
          <Text variant="muted">
            Plan trips, treks, and camps together — shared packing checklists, expenses, and clean settlements.
          </Text>
        </View>

        {network.isOffline ? (
          <StatusBanner
            tone="owed"
            title="You are offline"
            message="Connect to the internet to sign in with Google."
          />
        ) : null}

        {supabaseEnv.status !== 'configured' ? (
          <StatusBanner
            tone={supabaseEnv.status === 'invalid' ? 'destructive' : 'info'}
            title={
              supabaseEnv.status === 'invalid'
                ? 'Supabase key warning'
                : 'Supabase setup needed'
            }
            message={supabaseEnv.message}
          />
        ) : null}

        {supabaseEnv.status === 'configured' && googleAuthEnv.status !== 'configured' ? (
          <StatusBanner
            tone="info"
            title="Google sign-in setup needed"
            message={googleAuthEnv.message}
          />
        ) : null}

        {errorMessage ? (
          <StatusBanner
            tone="destructive"
            title="Could not sign in"
            message={errorMessage}
            actionLabel="Try again"
            onAction={handleGoogleSignIn}
            actionLoading={isSigningIn}
          />
        ) : null}

        <Card>
          <CardHeader>
            <Text variant="heading">Sign in</Text>
            <Text variant="muted">
              Use your Google account. You stay signed in on this device until you sign out.
            </Text>
          </CardHeader>
          <CardContent className="gap-3">
            <Button
              label={isSigningIn ? 'Signing in...' : 'Continue with Google'}
              size="lg"
              loading={isSigningIn}
              disabled={!canSignIn || isInitializing}
              onPress={handleGoogleSignIn}
              accessibilityLabel="Continue with Google"
            />
            <Text variant="muted">
              Your UPI ID (optional) is kept private and shared only with people in your trips.
            </Text>
          </CardContent>
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}
