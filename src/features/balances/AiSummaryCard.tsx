import { type ComponentRef, useEffect, useState, type RefObject } from 'react';
import { Platform, Pressable, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { SparklesIcon } from '@/components/AlpineIcons';
import { AIGlassCard, GLASS_RIPPLE } from '@/components/GlassCard';
import { innerGlassStyle, InsideGlassContext } from '@/components/GlassComponents';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import type { StructuredTripSummary } from './summaryModel';

export interface AiSummaryCardProps {
  summary: StructuredTripSummary | null;
  isLoading: boolean;
  isOutdated: boolean;
  isOffline: boolean;
  errorMessage: string | null;
  onSummarize: () => void;
  /** Optional ref override for `<BlurTargetView>`. */
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  /** False when scrolled off screen; pauses the floating edge blobs. */
  isVisible?: boolean;
}

/**
 * AI summary card:
 * - Dark mode: uses the single shared `<AIGlassCard>` (gradient outline #4D8784 -> #665E97,
 *   dark #1D2F3E base, GlassCard blur intensity 30 / blurReductionFactor 4.3 / tint="default").
 * - Light mode: crisp Trail Field Ledger card untouched.
 * - Inner sections use plain Views (never nested glass cards).
 */
export function AiSummaryCard({
  summary,
  isLoading,
  isOutdated,
  isOffline,
  errorMessage,
  onSummarize,
  blurTarget,
  isVisible = true,
}: AiSummaryCardProps) {
  const { colors, isDark } = useAppTheme();
  const reducedMotion = useReducedMotion();

  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});

  const shimmerPulse = useSharedValue(0.45);
  const contentOpacity = useSharedValue(summary ? 1 : 0);

  useEffect(() => {
    if (isLoading) {
      contentOpacity.value = withTiming(0.2, { duration: 160 });
      if (reducedMotion) {
        cancelAnimation(shimmerPulse);
        shimmerPulse.value = 0.65;
      } else {
        shimmerPulse.value = 0.35;
        shimmerPulse.value = withRepeat(
          withTiming(0.95, { duration: 850, easing: Easing.inOut(Easing.ease) }),
          -1,
          true
        );
      }
    } else {
      cancelAnimation(shimmerPulse);
      contentOpacity.value = withTiming(summary ? 1 : 0, { duration: reducedMotion ? 0 : 320 });
    }

    return () => {
      cancelAnimation(shimmerPulse);
    };
  }, [isLoading, reducedMotion, summary, shimmerPulse, contentOpacity]);

  const shimmerStyle = useAnimatedStyle(() => ({
    opacity: shimmerPulse.value,
  }));

  const contentFadeStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
  }));

  function toggleCard(userId: string, defaultExpanded: boolean) {
    setExpandedOverrides((prev) => {
      const current = prev[userId] ?? defaultExpanded;
      return { ...prev, [userId]: !current };
    });
  }

  const cardInner = (
    <View className="gap-3.5">
      <View className="flex-row items-center justify-between gap-2.5">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text variant="heading">Trip summary</Text>
          <Text className="text-[13px] leading-[18px] text-muted-foreground">
            Get expense insights &amp; highlights
          </Text>
        </View>
        {isDark ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              isLoading ? 'Writing summary' : summary ? 'Refresh summary' : 'Summarize with AI'
            }
            accessibilityState={{ disabled: isOffline || isLoading, busy: isLoading }}
            disabled={isOffline || isLoading}
            onPress={onSummarize}
            android_ripple={
              Platform.OS === 'android'
                ? isDark
                  ? GLASS_RIPPLE
                  : { color: colors.secondary, borderless: false }
                : undefined
            }
            style={({ pressed }) => [
              innerGlassStyle,
              (isOffline || isLoading) && { opacity: 0.55 },
              pressed && !isOffline && !isLoading && { opacity: 0.85 },
            ]}
            className="min-h-12 shrink-0 flex-row items-center gap-1.5 overflow-hidden rounded-full px-3.5 py-2"
          >
            <SparklesIcon size={14} color={colors.primary} />
            <Text className="text-[13px] leading-4 font-semibold text-foreground">
              {isLoading ? 'Writing...' : summary ? 'Refresh' : 'Summarize with AI'}
            </Text>
          </Pressable>
        ) : (
          <Button
            label={isLoading ? 'Writing...' : summary ? 'Refresh summary' : 'Summarize with AI'}
            variant="outline"
            loading={isLoading}
            disabled={isOffline}
            onPress={onSummarize}
          />
        )}
      </View>

      {isOffline && !summary ? (
        <Text variant="muted">
          You are offline. Share summary still works using your saved trip data.
        </Text>
      ) : null}

      {errorMessage && !isLoading ? (
        <StatusBanner tone="owed" title="Using built-in note" message={errorMessage} />
      ) : null}

      {/* Shimmer placeholders while loading */}
      {isLoading ? (
        <Animated.View
          accessibilityLabel="Generating trip summary"
          style={shimmerStyle}
          className="gap-2.5 border-t border-white/15 pt-3"
        >
          <View className="h-4 w-36 rounded-md bg-white/15" />
          <View className="h-5 w-4/5 rounded-md bg-white/15" />
          <View className="h-4 w-3/5 rounded-md bg-white/15" />
          <View className="mt-1 h-16 w-full rounded-xl bg-white/15" />
          <View className="h-4 w-2/3 rounded-md bg-white/15" />
        </Animated.View>
      ) : null}

      {summary && !isLoading ? (
        <Animated.View
          style={contentFadeStyle}
          className={cn(
            'gap-4 border-t pt-3',
            isDark ? 'border-white/15' : 'border-border'
          )}
        >
          {isOutdated ? (
            <StatusBanner
              tone="owed"
              title="Outdated — balances changed"
              message="Tap Refresh summary to update this summary with the latest numbers."
            />
          ) : null}

          {/* 1. What to do now */}
          <View className="gap-1.5">
            <Text variant="label" className="text-muted-foreground">
              What to do now
            </Text>
            {summary.whatToDoNow.length === 0 ? (
              <Text variant="default" className="font-semibold text-foreground">
                Nothing to pay or receive.
              </Text>
            ) : (
              <View className="gap-1.5">
                {summary.whatToDoNow.map((line, i) => (
                  <Text
                    key={`${line.kind}:${line.fromUserId}:${line.toUserId}:${i}`}
                    variant="default"
                    style={{ fontVariant: ['tabular-nums'] }}
                    className={cn(
                      'font-semibold',
                      line.kind === 'waiting' ? 'text-owed' : 'text-foreground'
                    )}
                  >
                    {line.text}
                  </Text>
                ))}
              </View>
            )}
          </View>

          {/* 2. How we got this (plain inner view, never nested glass) */}
          <View
            style={isDark ? innerGlassStyle : undefined}
            className={cn('gap-1.5 rounded-xl p-3', !isDark && 'bg-muted')}
          >
            <Text variant="label" className="text-foreground">
              How we got this
            </Text>
            {summary.howWeGotThis.rows.map((row) => (
              <View
                key={row.label}
                className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"
              >
                <Text variant="muted">{row.label}</Text>
                <Text
                  variant="label"
                  style={{ fontVariant: ['tabular-nums'] }}
                  className="text-foreground"
                >
                  {row.value}
                </Text>
              </View>
            ))}
          </View>

          {/* 3. One row per member ("You" first; plain inner view, never nested glass) */}
          <View className="gap-2">
            <Text variant="label" className="text-muted-foreground">
              Each person
            </Text>
            {summary.memberCards.map((card) => {
              const isExpanded = expandedOverrides[card.userId] ?? card.defaultExpanded;
              const resultColorClass =
                card.resultKind === 'gets_back'
                  ? 'text-primary'
                  : card.resultKind === 'needs_to_pay'
                    ? 'text-owed'
                    : 'text-muted-foreground';

              return (
                <View
                  key={card.userId}
                  style={isDark ? innerGlassStyle : undefined}
                  className={cn(
                    'overflow-hidden rounded-xl',
                    !isDark && 'border border-border bg-background'
                  )}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${card.displayName}. ${card.resultHeadline}`}
                    accessibilityState={{ expanded: isExpanded }}
                    onPress={() => toggleCard(card.userId, card.defaultExpanded)}
                    android_ripple={
                      Platform.OS === 'android'
                        ? isDark
                          ? GLASS_RIPPLE
                          : { color: colors.secondary, borderless: false }
                        : undefined
                    }
                    style={({ pressed }) => [pressed && { opacity: 0.85 }]}
                    className="min-h-12 gap-1 px-3.5 py-3"
                  >
                    <View className="flex-row flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                      <Text variant="heading" className="flex-shrink text-foreground">
                        {card.displayName}
                      </Text>
                      <Text variant="muted">{isExpanded ? 'Hide' : 'Details'}</Text>
                    </View>
                    <Text
                      variant="label"
                      style={{ fontVariant: ['tabular-nums'] }}
                      className={resultColorClass}
                    >
                      {card.resultHeadline}
                    </Text>
                  </Pressable>

                  {isExpanded && card.lineItems.length > 0 ? (
                    <View
                      className={cn(
                        'gap-1 border-t px-3.5 py-2.5',
                        isDark ? 'border-white/15 bg-white/5' : 'border-border bg-card'
                      )}
                    >
                      {card.lineItems.map((item, idx) => (
                        <View
                          key={`${item.label}:${idx}`}
                          className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"
                        >
                          <View className="min-w-0 flex-1">
                            <Text variant="muted" className="text-foreground">
                              {item.label}
                            </Text>
                            {item.note ? (
                              <Text variant="mono" className="text-muted-foreground">
                                {item.note}
                              </Text>
                            ) : null}
                          </View>
                          <Text
                            variant="label"
                            style={{ fontVariant: ['tabular-nums'] }}
                            className="text-foreground"
                          >
                            {item.formattedAmount}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>

          {/* 4. Combined-transfers explanation */}
          {summary.combinedTransfersNote ? (
            <Text variant="muted">{summary.combinedTransfersNote}</Text>
          ) : null}

          {/* 5. Ended / unsynced notes */}
          {summary.statusNotes.length > 0 ? (
            <View className="gap-1">
              {summary.statusNotes.map((note) => (
                <Text key={note} variant="muted" className="text-owed">
                  {note}
                </Text>
              ))}
            </View>
          ) : null}

          {/* 6. Single warm closing sentence */}
          <View
            className={cn(
              'gap-1 border-t pt-3',
              isDark ? 'border-white/15' : 'border-border'
            )}
          >
            <Text variant="default" className="italic text-foreground">
              {summary.closingLine}
            </Text>
            <Text variant="mono" className="text-muted-foreground">
              {summary.closingSource === 'ai'
                ? 'AI NOTE'
                : summary.closingSource === 'cache'
                  ? 'AI NOTE (SAVED)'
                  : 'TRIP NOTE'}
            </Text>
          </View>
        </Animated.View>
      ) : null}
    </View>
  );

  if (!isDark) {
    return (
      <View className="rounded-2xl border border-border bg-card p-4">
        {cardInner}
      </View>
    );
  }

  return (
    <AIGlassCard blurTarget={blurTarget} isGenerating={isLoading} isVisible={isVisible}>
      <InsideGlassContext.Provider value={true}>{cardInner}</InsideGlassContext.Provider>
    </AIGlassCard>
  );
}
