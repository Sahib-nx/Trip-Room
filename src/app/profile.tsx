import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { type ThemePreference } from '@/constants/theme';
import { useAuth } from '@/features/auth/AuthProvider';
import { AvatarPickerField } from '@/features/auth/AvatarPickerField';
import {
  deleteAvatar,
  getAvatarPublicUrl,
  pickAvatarFromLibrary,
  prepareAvatarImage,
  uploadAvatar,
  type PreparedAvatar,
} from '@/features/auth/avatarImage';
import { profileQueryKeys, updateMyProfile } from '@/features/auth/profileApi';
import { useMyPrivateDetails, useMyProfile } from '@/features/auth/useMyProfile';
import { validateDisplayName, validateUpiId } from '@/features/auth/validation';
import { getInstalledVersionInfo } from '@/features/updates/apkUpdater';
import { useTrackUnsavedChanges } from '@/features/updates/UpdateGuardContext';
import { useManualUpdateCheck } from '@/features/updates/UpdateManager';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';

const THEME_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function ProfileScreen() {
  const { user, userId, isInitializing, signOut } = useAuth();
  const { preference, resolvedTheme, colors, setPreference } = useAppTheme();
  const { checkNow, isChecking: isCheckingUpdate } = useManualUpdateCheck();
  const network = useNetworkStatus();
  const queryClient = useQueryClient();
  const router = useRouter();
  const installedVersion = getInstalledVersionInfo();

  const profileQuery = useMyProfile(userId);
  const privateQuery = useMyPrivateDetails(userId);

  const [displayNameDraft, setDisplayNameDraft] = useState<string | null>(null);
  const [upiIdDraft, setUpiIdDraft] = useState<string | null>(null);
  const [pendingAvatar, setPendingAvatar] = useState<PreparedAvatar | null>(null);
  const [removeExistingAvatar, setRemoveExistingAvatar] = useState(false);

  const [displayNameError, setDisplayNameError] = useState<string | null>(null);
  const [upiError, setUpiError] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [isPickingPhoto, setIsPickingPhoto] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [updateCheckStatus, setUpdateCheckStatus] = useState<{
    tone: 'info' | 'primary' | 'owed' | 'destructive';
    title: string;
    message: string;
  } | null>(null);

  const displayName = displayNameDraft ?? profileQuery.profile?.display_name ?? '';
  const upiId = upiIdDraft ?? privateQuery.data?.upi_id ?? '';
  const hasUnsavedChanges =
    displayNameDraft !== null ||
    upiIdDraft !== null ||
    pendingAvatar !== null ||
    removeExistingAvatar;
  useTrackUnsavedChanges('profile-form', hasUnsavedChanges);

  async function handleManualUpdateCheck() {
    if (isCheckingUpdate) return;
    setUpdateCheckStatus(null);
    const result = await checkNow();
    if (result.status === 'up_to_date') {
      setUpdateCheckStatus({
        tone: 'primary',
        title: 'Up to date',
        message: `You are running the latest version (${result.installedVersion}, build ${result.installedVersionCode}).`,
      });
    } else if (result.status === 'update_available') {
      setUpdateCheckStatus({
        tone: 'owed',
        title: result.forced ? 'Update required' : 'Update available',
        message: `Trip Room ${result.manifest.tag} is available.`,
      });
    } else if (result.status === 'error') {
      setUpdateCheckStatus({
        tone: 'destructive',
        title: 'Could not check for updates',
        message: result.message,
      });
    } else if (result.status === 'skipped_platform') {
      setUpdateCheckStatus({
        tone: 'info',
        title: 'Android only',
        message: 'APK release checks run on Android builds.',
      });
    }
  }

  if (!isInitializing && !userId) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  const currentAvatarUrl = removeExistingAvatar
    ? null
    : getAvatarPublicUrl(profileQuery.profile?.avatar_path);

  async function handlePickPhoto() {
    if (isPickingPhoto || isSaving) return;
    setAvatarError(null);
    setSavedNotice(null);
    setIsPickingPhoto(true);
    try {
      const pickedUri = await pickAvatarFromLibrary();
      if (!pickedUri) return;
      const prepared = await prepareAvatarImage(pickedUri);
      setPendingAvatar(prepared);
      setRemoveExistingAvatar(false);
    } catch (error) {
      setAvatarError(normalizeError(error, { isOffline: network.isOffline }).userMessage);
    } finally {
      setIsPickingPhoto(false);
    }
  }

  async function handleSave() {
    if (!userId || !profileQuery.profile || isSaving) return;

    const dErr = validateDisplayName(displayName);
    const upiErr = validateUpiId(upiId);
    setDisplayNameError(dErr);
    setUpiError(upiErr);
    setFormError(null);
    setSavedNotice(null);

    if (dErr || upiErr) {
      setFormError('Fix the highlighted fields below before saving.');
      return;
    }

    setIsSaving(true);
    try {
      const previousPath = profileQuery.profile.avatar_path;
      let nextAvatarPath = removeExistingAvatar ? null : previousPath;

      if (pendingAvatar) {
        nextAvatarPath = await uploadAvatar({
          userId,
          avatar: pendingAvatar,
          previousPath,
          isOffline: network.isOffline,
        });
      }

      const { profile, privateDetails } = await updateMyProfile({
        userId,
        displayName,
        avatarPath: nextAvatarPath,
        upiId,
        isOffline: network.isOffline,
      });

      if (removeExistingAvatar && previousPath && !pendingAvatar) {
        void deleteAvatar(previousPath);
      }

      queryClient.setQueryData(profileQueryKeys.profile(userId), profile);
      queryClient.setQueryData(profileQueryKeys.privateDetails(userId), privateDetails);
      setDisplayNameDraft(null);
      setUpiIdDraft(null);
      setPendingAvatar(null);
      setRemoveExistingAvatar(false);
      setSavedNotice('Profile saved.');
    } catch (error) {
      setFormError(normalizeError(error, { isOffline: network.isOffline }).userMessage);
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
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['bottom', 'left', 'right']}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          className="flex-1 bg-background"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="mx-auto w-full max-w-md px-4 py-5 gap-5"
        >
          {network.isOffline ? (
            <StatusBanner
              tone="owed"
              title="You are offline"
              message="Showing saved profile details. Reconnect to save changes."
            />
          ) : null}

          {profileQuery.isError && !profileQuery.profile ? (
            <StatusBanner
              tone="destructive"
              title="Could not load profile"
              message={normalizeError(profileQuery.error, { isOffline: network.isOffline }).userMessage}
              actionLabel="Retry"
              onAction={() => void profileQuery.refetch()}
              actionLoading={profileQuery.isFetching}
            />
          ) : null}

          {formError ? (
            <StatusBanner tone="destructive" title="Could not save" message={formError} />
          ) : null}

          {savedNotice ? (
            <StatusBanner tone="primary" title="Updated" message={savedNotice} />
          ) : null}

          {profileQuery.profile ? (
            <Card>
              <CardHeader>
                <Text variant="heading">@{profileQuery.profile.username}</Text>
                {user?.email ? <Text variant="muted">{user.email}</Text> : null}
              </CardHeader>
              <CardContent className="gap-4">
                <AvatarPickerField
                  displayName={displayName || profileQuery.profile.username}
                  currentImageUrl={currentAvatarUrl}
                  pendingAvatar={pendingAvatar}
                  isPicking={isPickingPhoto}
                  disabled={isSaving}
                  onPick={handlePickPhoto}
                  onRemove={
                    pendingAvatar || currentAvatarUrl
                      ? () => {
                          setPendingAvatar(null);
                          setRemoveExistingAvatar(true);
                          setSavedNotice(null);
                        }
                      : undefined
                  }
                  error={avatarError}
                />

                <Input
                  label="Display name"
                  value={displayName}
                  onChangeText={(value) => {
                    setDisplayNameDraft(value);
                    setSavedNotice(null);
                    if (displayNameError) setDisplayNameError(null);
                  }}
                  onBlur={() => setDisplayNameError(validateDisplayName(displayName))}
                  autoCapitalize="words"
                  maxLength={50}
                  error={displayNameError}
                  editable={!isSaving}
                />

                <Input
                  label="UPI ID (optional)"
                  value={upiId}
                  onChangeText={(value) => {
                    setUpiIdDraft(value);
                    setSavedNotice(null);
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

                {privateQuery.isError ? (
                  <StatusBanner
                    tone="owed"
                    title="Could not refresh UPI ID"
                    message="Tap retry before editing your UPI ID."
                    actionLabel="Retry"
                    onAction={() => void privateQuery.refetch()}
                    actionLoading={privateQuery.isFetching}
                  />
                ) : null}

                <Button
                  label={isSaving ? 'Saving...' : 'Save changes'}
                  size="lg"
                  loading={isSaving}
                  disabled={network.isOffline || isPickingPhoto}
                  onPress={handleSave}
                />
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <Text variant="heading">Appearance</Text>
              <Text variant="muted">Active: {resolvedTheme} mode.</Text>
            </CardHeader>
            <CardContent>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel="Theme preference"
                className="flex-row gap-2 rounded-lg bg-muted p-1"
              >
                {THEME_OPTIONS.map((option) => {
                  const selected = preference === option.value;
                  return (
                    <Pressable
                      key={option.value}
                      accessibilityRole="radio"
                      accessibilityLabel={`${option.label} theme`}
                      accessibilityState={{ selected }}
                      onPress={() => setPreference(option.value)}
                      android_ripple={
                        Platform.OS === 'android' ? { color: colors.secondary } : undefined
                      }
                      style={({ pressed }) => [pressed && { opacity: 0.8 }]}
                      className={cn(
                        'min-h-12 flex-1 items-center justify-center rounded-md px-2',
                        selected ? 'bg-primary' : 'bg-transparent'
                      )}
                    >
                      <Text
                        variant="label"
                        className={selected ? 'text-primary-foreground' : 'text-foreground'}
                      >
                        {option.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <Text variant="heading">App updates</Text>
              <Text variant="muted">
                Installed version {installedVersion.version} (build {installedVersion.versionCode}).
              </Text>
            </CardHeader>
            <CardContent className="gap-3">
              {updateCheckStatus ? (
                <StatusBanner
                  tone={updateCheckStatus.tone}
                  title={updateCheckStatus.title}
                  message={updateCheckStatus.message}
                />
              ) : null}
              <Button
                label={isCheckingUpdate ? 'Checking...' : 'Check for updates'}
                variant="outline"
                loading={isCheckingUpdate}
                onPress={handleManualUpdateCheck}
              />
            </CardContent>
          </Card>

          <Button
            label="Sign out"
            variant="destructive"
            loading={isSigningOut}
            disabled={isSaving}
            onPress={handleSignOut}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
