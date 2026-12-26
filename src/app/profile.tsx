import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ArrowLeftIcon } from '@/components/AlpineIcons';
import { AppLogo } from '@/components/AppLogo';
import { AlpineBackground, AuroraEmeraldPillFill, GlassBlurFill, innerGlassStyle } from '@/components/GlassComponents';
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
import { useOfflineQueue } from '@/features/offline/OfflineQueueProvider';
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
  const { preference, resolvedTheme, isDark, colors, setPreference } = useAppTheme();
  const { checkNow, isChecking: isCheckingUpdate } = useManualUpdateCheck();
  const { totalUnsyncedCount, isSyncing, syncNow, clearQueueForSignOut } = useOfflineQueue();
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
  const [signOutWarningOpen, setSignOutWarningOpen] = useState(false);
  const [signOutSyncNote, setSignOutSyncNote] = useState<string | null>(null);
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

  async function performSignOut(deleteUnsynced: boolean) {
    if (isSigningOut) return;
    setIsSigningOut(true);
    setSignOutWarningOpen(false);
    try {
      if (deleteUnsynced) {
        await clearQueueForSignOut();
      }
      await signOut(queryClient);
      router.replace('/(auth)/sign-in');
    } finally {
      setIsSigningOut(false);
    }
  }

  async function handleSignOutPress() {
    if (isSigningOut || isSaving) return;
    if (totalUnsyncedCount > 0) {
      setSignOutSyncNote(null);
      setSignOutWarningOpen(true);
      return;
    }
    await performSignOut(false);
  }

  async function handleSyncBeforeSignOut() {
    setSignOutSyncNote(null);
    const remaining = await syncNow();
    if (remaining === 0) {
      await performSignOut(false);
    } else {
      setSignOutSyncNote(
        `${remaining} change${remaining === 1 ? '' : 's'} still waiting to sync. Connect to the internet or resolve conflicts before signing out.`
      );
    }
  }

  return (
    <AlpineBackground>
    <SafeAreaView
      style={{ flex: 1, backgroundColor: 'transparent' }}
      edges={['top', 'bottom', 'left', 'right']}
    >
      {/* Floating transparent header with circular frosted back button */}
      <View className="flex-row items-center gap-3 px-4 py-2.5">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => router.back()}
          android_ripple={Platform.OS === 'android' ? { color: colors.secondary } : undefined}
          style={({ pressed }) => [
            isDark && {
              borderColor: 'rgba(255, 255, 255, 0.18)',
              borderTopColor: 'rgba(255, 255, 255, 0.32)',
              overflow: 'hidden',
              ...(Platform.OS === 'web'
                ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                : null),
            },
            pressed && { opacity: 0.7 },
          ]}
          className={cn(
            'min-h-12 min-w-12 shrink-0 items-center justify-center',
            isDark
              ? 'h-12 w-12 rounded-full border'
              : 'rounded-lg'
          )}
        >
          {isDark ? <GlassBlurFill /> : null}
          <View style={{ position: 'relative', zIndex: 1 }}>
            <ArrowLeftIcon size={20} color={colors.foreground} />
          </View>
        </Pressable>
        <Text variant="heading" className="min-w-0 flex-1">
          Profile
        </Text>
      </View>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          className="flex-1 bg-transparent"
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
                style={isDark ? innerGlassStyle : undefined}
                className={cn(
                  'flex-row p-1',
                  isDark
                    ? 'rounded-full'
                    : 'gap-2 rounded-lg bg-muted'
                )}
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
                        'min-h-12 flex-1 items-center justify-center overflow-hidden px-2',
                        isDark ? 'rounded-full' : 'rounded-md',
                        selected
                          ? isDark
                            ? 'bg-transparent'
                            : 'bg-primary'
                          : 'bg-transparent'
                      )}
                    >
                      {isDark && selected ? <AuroraEmeraldPillFill /> : null}
                      <Text
                        variant="label"
                        style={isDark && selected ? { color: '#FFFFFF' } : undefined}
                        className={
                          selected
                            ? isDark
                              ? 'font-bold'
                              : 'text-primary-foreground'
                            : 'text-foreground'
                        }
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
              <View className="flex-row items-center gap-3">
                <AppLogo variant="badge" size={40} />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text variant="heading">App updates</Text>
                  <Text variant="muted">
                    Trip Room {installedVersion.version} (build {installedVersion.versionCode}).
                  </Text>
                </View>
              </View>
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
            onPress={() => void handleSignOutPress()}
          />
        </ScrollView>
      </KeyboardAvoidingView>

      <Modal
        visible={signOutWarningOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setSignOutWarningOpen(false)}
      >
        <View className="flex-1 justify-center bg-black/50 px-5">
          <View
            accessibilityViewIsModal
            className="gap-4 rounded-2xl border border-border bg-card p-5"
          >
            <Text variant="heading">Unsynced offline changes</Text>
            <Text variant="muted">
              You have {totalUnsyncedCount} change{totalUnsyncedCount === 1 ? '' : 's'} waiting to sync. Another account can never see or send them.
            </Text>
            {signOutSyncNote ? (
              <StatusBanner tone="owed" title="Still unsynced" message={signOutSyncNote} />
            ) : null}
            <View className="gap-2">
              <Button
                label={isSyncing ? 'Syncing...' : 'Sync now'}
                loading={isSyncing}
                disabled={network.isOffline || isSigningOut}
                onPress={() => void handleSyncBeforeSignOut()}
              />
              <Button
                label="Delete and sign out"
                variant="destructive"
                loading={isSigningOut}
                disabled={isSyncing}
                onPress={() => void performSignOut(true)}
              />
              <Button
                label="Cancel"
                variant="secondary"
                disabled={isSyncing || isSigningOut}
                onPress={() => setSignOutWarningOpen(false)}
              />
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
    </AlpineBackground>
  );
}
