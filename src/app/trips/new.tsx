import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ArrowLeftIcon } from '@/components/AlpineIcons';
import { AlpineBackground, AuroraEmeraldPillFill, GlassBlurFill, innerGlassStyle } from '@/components/GlassComponents';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { createTrip, tripQueryKeys } from '@/features/trips/tripsApi';
import {
  getLocalTodayIso,
  validateTripDate,
  validateTripDateRange,
  validateTripName,
} from '@/features/trips/validation';
import { useTrackUnsavedChanges } from '@/features/updates/UpdateGuardContext';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import type { TripType } from '@/types/database';

const TRIP_TYPES: readonly { value: TripType; label: string }[] = [
  { value: 'trip', label: 'Trip' },
  { value: 'trek', label: 'Trek' },
  { value: 'camp', label: 'Camp' },
];

export default function NewTripScreen() {
  const { userId, isInitializing } = useAuth();
  const { colors, isDark } = useAppTheme();
  const network = useNetworkStatus();
  const queryClient = useQueryClient();
  const router = useRouter();

  const defaultDate = getLocalTodayIso();
  const [name, setName] = useState('');
  const [tripType, setTripType] = useState<TripType>('trip');
  const [startDate, setStartDate] = useState(defaultDate);
  const [endDate, setEndDate] = useState(defaultDate);

  const [nameError, setNameError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [endError, setEndError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  const isDirty = Boolean(name.trim() || startDate !== defaultDate || endDate !== defaultDate);
  useTrackUnsavedChanges('new-trip-form', isDirty);

  if (!isInitializing && !userId) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  async function handleCreate() {
    if (!userId || isCreating) return;

    const nErr = validateTripName(name);
    const sErr = validateTripDate(startDate, 'Start date');
    const eErr = validateTripDateRange(startDate, endDate);

    setNameError(nErr);
    setStartError(sErr);
    setEndError(sErr ? validateTripDate(endDate, 'End date') : eErr);
    setFormError(null);

    if (nErr || sErr || eErr) {
      setFormError('Fix the highlighted fields below to create this trip.');
      return;
    }

    setIsCreating(true);
    try {
      const trip = await createTrip({
        name,
        tripType,
        startDate,
        endDate,
        isOffline: network.isOffline,
      });
      await queryClient.invalidateQueries({ queryKey: tripQueryKeys.myTrips(userId) });
      router.replace({ pathname: '/trip/[tripId]', params: { tripId: trip.id } });
    } catch (err) {
      setFormError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
    } finally {
      setIsCreating(false);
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
          New trip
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
              message="Reconnect to create a new trip."
            />
          ) : null}

          {formError ? (
            <StatusBanner tone="destructive" title="Could not create trip" message={formError} />
          ) : null}

          <Card>
            <CardContent className="gap-4">
              <Input
                label="Trip name"
                value={name}
                onChangeText={(val) => {
                  setName(val);
                  if (nameError) setNameError(null);
                }}
                onBlur={() => setNameError(validateTripName(name))}
                maxLength={80}
                placeholder="e.g. Kedarkantha Winter Trek"
                error={nameError}
                editable={!isCreating}
              />

              <View className="gap-1.5">
                <Text variant="label">Type</Text>
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel="Trip type"
                  style={isDark ? innerGlassStyle : undefined}
                  className={cn(
                    'flex-row p-1',
                    isDark
                      ? 'rounded-full'
                      : 'gap-2 rounded-lg bg-muted'
                  )}
                >
                  {TRIP_TYPES.map((option) => {
                    const selected = tripType === option.value;
                    return (
                      <Pressable
                        key={option.value}
                        accessibilityRole="radio"
                        accessibilityLabel={option.label}
                        accessibilityState={{ selected }}
                        onPress={() => setTripType(option.value)}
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
              </View>

              <Input
                label="Start date"
                value={startDate}
                onChangeText={(val) => {
                  setStartDate(val);
                  if (startError) setStartError(null);
                }}
                onBlur={() => setStartError(validateTripDate(startDate, 'Start date'))}
                placeholder="YYYY-MM-DD"
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={10}
                error={startError}
                editable={!isCreating}
              />

              <Input
                label="End date"
                value={endDate}
                onChangeText={(val) => {
                  setEndDate(val);
                  if (endError) setEndError(null);
                }}
                onBlur={() => setEndError(validateTripDateRange(startDate, endDate))}
                placeholder="YYYY-MM-DD"
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={10}
                helperText="Format: YYYY-MM-DD (must be on or after start date)."
                error={endError}
                editable={!isCreating}
              />

              <Button
                label={isCreating ? 'Creating...' : 'Create trip'}
                size="lg"
                loading={isCreating}
                disabled={network.isOffline}
                onPress={handleCreate}
              />
            </CardContent>
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
    </AlpineBackground>
  );
}
