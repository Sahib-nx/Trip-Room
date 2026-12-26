import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppLogo } from '@/components/AppLogo';
import { AlpineBackground } from '@/components/GlassComponents';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { AvatarPickerField } from '@/features/auth/AvatarPickerField';
import {
  pickAvatarFromLibrary,
  prepareAvatarImage,
  uploadAvatar,
  type PreparedAvatar,
} from '@/features/auth/avatarImage';
import { createMyProfile, profileQueryKeys } from '@/features/auth/profileApi';
import {
  normalizeUsername,
  validateDisplayName,
  validateUpiId,
  validateUsername,
} from '@/features/auth/validation';
import { useTrackUnsavedChanges } from '@/features/updates/UpdateGuardContext';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { normalizeError } from '@/lib/errors';

export default function OnboardingScreen() {
  const { user, userId, isInitializing, signOut } = useAuth();
  const network = useNetworkStatus();
  const queryClient = useQueryClient();
  const router = useRouter();

  const initialName =
    (typeof user?.user_metadata?.full_name === 'string' && user.user_metadata.full_name) ||
    (typeof user?.user_metadata?.name === 'string' && user.user_metadata.name) ||
    '';

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState(initialName);
  const [upiId, setUpiId] = useState('');
  const [pendingAvatar, setPendingAvatar] = useState<PreparedAvatar | null>(null);

  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [displayNameError, setDisplayNameError] = useState<string | null>(null);
  const [upiError, setUpiError] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [isPickingPhoto, setIsPickingPhoto] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const isDirty = Boolean(
    username.trim() || upiId.trim() || pendingAvatar || displayName !== initialName
  );
  useTrackUnsavedChanges('onboarding-form', isDirty);

  if (!isInitializing && !userId) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  async function handlePickPhoto() {
    if (isPickingPhoto || isSaving) return;
    setAvatarError(null);
    setIsPickingPhoto(true);
    try {
      const pickedUri = await pickAvatarFromLibrary();
      if (!pickedUri) return;
      const prepared = await prepareAvatarImage(pickedUri);
      setPendingAvatar(prepared);
    } catch (error) {
      setAvatarError(normalizeError(error, { isOffline: network.isOffline }).userMessage);
    } finally {
      setIsPickingPhoto(false);
    }
  }

  async function handleSubmit() {
    if (!userId || isSaving) return;

    const uErr = validateUsername(username);
    const dErr = validateDisplayName(displayName);
    const upiErr = validateUpiId(upiId);

    setUsernameError(uErr);
    setDisplayNameError(dErr);
    setUpiError(upiErr);
    setFormError(null);

    if (uErr || dErr || upiErr) {
      setFormError('Fix the highlighted fields below to continue.');
      return;
    }

    setIsSaving(true);
    try {
      let avatarPath: string | null = null;
      if (pendingAvatar) {
        avatarPath = await uploadAvatar({
          userId,
          avatar: pendingAvatar,
          isOffline: network.isOffline,
        });
      }

      const { profile, privateDetails } = await createMyProfile({
        userId,
        username,
        displayName,
        avatarPath,
        upiId,
        isOffline: network.isOffline,
      });

      queryClient.setQueryData(profileQueryKeys.profile(userId), profile);
      queryClient.setQueryData(profileQueryKeys.privateDetails(userId), privateDetails);
      router.replace('/');
    } catch (error) {
      const normalized = normalizeError(error, { isOffline: network.isOffline });
      if (normalized.status === 409) {
        setUsernameError(normalized.userMessage);
      }
      setFormError(normalized.userMessage);
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSignOut() {
    if (isSigningOut || isSaving) return;
    setIsSigningOut(true);
    try {
      await signOut(queryClient);
      router.replace('/(auth)/sign-in');
    } finally {
      setIsSigningOut(false);
    }
  }

  return (
    <AlpineBackground>
    <SafeAreaView
      style={{ flex: 1, backgroundColor: 'transparent' }}
      edges={['top', 'bottom', 'left', 'right']}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          className="flex-1 bg-transparent"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="mx-auto w-full max-w-md px-4 py-6 gap-5"
        >
          <View className="flex-row items-center gap-3">
            <AppLogo variant="badge" size={48} />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text variant="title">Set up your profile</Text>
              <Text variant="muted">
                Choose a unique username so friends can find and invite you to trips.
              </Text>
            </View>
          </View>

          {network.isOffline ? (
            <StatusBanner
              tone="owed"
              title="You are offline"
              message="Reconnect before saving your profile."
            />
          ) : null}

          {formError ? (
            <StatusBanner tone="destructive" title="Could not save profile" message={formError} />
          ) : null}

          <Card>
            <CardHeader>
              <Text variant="heading">Your details</Text>
            </CardHeader>
            <CardContent className="gap-4">
              <AvatarPickerField
                displayName={displayName || username}
                currentImageUrl={null}
                pendingAvatar={pendingAvatar}
                isPicking={isPickingPhoto}
                disabled={isSaving}
                onPick={handlePickPhoto}
                onRemove={pendingAvatar ? () => setPendingAvatar(null) : undefined}
                error={avatarError}
              />

              <Input
                label="Username"
                value={username}
                onChangeText={(value) => {
                  const normalized = normalizeUsername(value).replace(/[^a-z0-9_]/g, '');
                  setUsername(normalized);
                  if (usernameError) setUsernameError(null);
                }}
                onBlur={() => setUsernameError(validateUsername(username))}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={20}
                placeholder="e.g. sahib_trek"
                helperText="3–20 characters: lowercase letters (a-z), numbers (0-9), and underscores (_)."
                error={usernameError}
                editable={!isSaving}
              />

              <Input
                label="Display name"
                value={displayName}
                onChangeText={(value) => {
                  setDisplayName(value);
                  if (displayNameError) setDisplayNameError(null);
                }}
                onBlur={() => setDisplayNameError(validateDisplayName(displayName))}
                autoCapitalize="words"
                maxLength={50}
                placeholder="Your name"
                error={displayNameError}
                editable={!isSaving}
              />

              <Input
                label="UPI ID (optional)"
                value={upiId}
                onChangeText={(value) => {
                  setUpiId(value);
                  if (upiError) setUpiError(null);
                }}
                onBlur={() => setUpiError(validateUpiId(upiId))}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={100}
                placeholder="name@okhdfcbank"
                helperText="Visible only to people who share a trip with you."
                error={upiError}
                editable={!isSaving}
              />

              <Button
                label={isSaving ? 'Saving...' : 'Save profile'}
                size="lg"
                loading={isSaving}
                disabled={network.isOffline || isPickingPhoto}
                onPress={handleSubmit}
              />
            </CardContent>
          </Card>

          <Button
            label="Sign out"
            variant="secondary"
            loading={isSigningOut}
            disabled={isSaving}
            onPress={handleSignOut}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
    </AlpineBackground>
  );
}
