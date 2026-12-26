import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { createTrip, tripQueryKeys } from '@/features/trips/tripsApi';
import {
  validateTripDate,
  validateTripDateRange,
  validateTripName,
} from '@/features/trips/validation';
import { useTrackUnsavedChanges } from '@/features/updates/UpdateGuardContext';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import type { TripSplitStyle, TripType } from '@/types/database';

const TRIP_TYPES: readonly { value: TripType; label: string }[] = [
  { value: 'trip', label: 'Trip' },
  { value: 'trek', label: 'Trek' },
  { value: 'camp', label: 'Camp' },
];

const SPLIT_STYLES: readonly { value: TripSplitStyle; label: string; hint: string }[] = [
  {
    value: 'equal_all',
    label: 'Split total equally',
    hint: 'Every expense is shared across all members (mark personal ones separately).',
  },
  {
    value: 'per_expense',
    label: 'Choose per expense',
    hint: 'Pick who shares each expense as you add it.',
  },
];

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function NewTripScreen() {
  const { userId, isInitializing } = useAuth();
  const { colors } = useAppTheme();
  const network = useNetworkStatus();
  const queryClient = useQueryClient();
  const router = useRouter();

  const defaultDate = todayIso();
  const [name, setName] = useState('');
  const [tripType, setTripType] = useState<TripType>('trip');
  const [splitStyle, setSplitStyle] = useState<TripSplitStyle>('equal_all');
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
        splitStyle,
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
                  className="flex-row gap-2 rounded-lg bg-muted p-1"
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

              <View className="gap-2">
                <Text variant="label">Split style</Text>
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel="Trip split style"
                  className="gap-2"
                >
                  {SPLIT_STYLES.map((opt) => {
                    const selected = splitStyle === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        onPress={() => setSplitStyle(opt.value)}
                        android_ripple={
                          Platform.OS === 'android' ? { color: colors.secondary } : undefined
                        }
                        style={({ pressed }) => [pressed && { opacity: 0.85 }]}
                        className={cn(
                          'min-h-12 gap-0.5 rounded-lg border px-3.5 py-2.5',
                          selected ? 'border-primary bg-secondary' : 'border-input bg-card'
                        )}
                      >
                        <Text
                          variant="label"
                          className={selected ? 'text-primary' : 'text-foreground'}
                        >
                          {opt.label}
                        </Text>
                        <Text variant="muted">{opt.hint}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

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
  );
}
