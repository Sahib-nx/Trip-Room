import { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { SparklesIcon } from '@/components/AlpineIcons';
import { GlassSheenFill, GlassSpecularEdge } from '@/components/GlassComponents';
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
}

/**
 * Redesigned AI summary card:
 * - While generating: soft rotating gradient glow (blue -> purple -> pink -> orange)
 *   powered by installed Reanimated + react-native-svg (zero new native libraries!)
 *   plus shimmer placeholder lines.
 * - When done: animation stops completely, glow settles, and content fades in cleanly.
 * - Respects reduced motion and keeps crisp AA/AAA contrast in light and dark modes.
 */
export function AiSummaryCard({
  summary,
  isLoading,
  isOutdated,
  isOffline,
  errorMessage,
  onSummarize,
}: AiSummaryCardProps) {
  const { colors, isDark } = useAppTheme();
  const reducedMotion = useReducedMotion();

  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [ringSize, setRingSize] = useState({ width: 320, height: 220 });

  const rotation = useSharedValue(0);
  const glowOpacity = useSharedValue(0);
  const shimmerPulse = useSharedValue(0.45);
  const contentOpacity = useSharedValue(summary ? 1 : 0);

  useEffect(() => {
    if (isLoading) {
      glowOpacity.value = withTiming(1, { duration: 240 });
      contentOpacity.value = withTiming(0.2, { duration: 160 });

      if (reducedMotion) {
        cancelAnimation(rotation);
        cancelAnimation(shimmerPulse);
        rotation.value = 0;
        shimmerPulse.value = 0.65;
      } else {
        rotation.value = 0;
        rotation.value = withRepeat(
          withTiming(360, { duration: 2800, easing: Easing.linear }),
          -1,
          false
        );
        shimmerPulse.value = 0.35;
        shimmerPulse.value = withRepeat(
          withTiming(0.95, { duration: 850, easing: Easing.inOut(Easing.ease) }),
          -1,
          true
        );
      }
    } else {
      cancelAnimation(rotation);
      cancelAnimation(shimmerPulse);
      glowOpacity.value = withTiming(0, { duration: 480 });
      contentOpacity.value = withTiming(summary ? 1 : 0, { duration: reducedMotion ? 0 : 320 });
    }

    return () => {
      cancelAnimation(rotation);
      cancelAnimation(shimmerPulse);
    };
  }, [isLoading, reducedMotion, summary, rotation, glowOpacity, shimmerPulse, contentOpacity]);

  const glowWrapStyle = useAnimatedStyle(() => ({
    opacity: glowOpacity.value,
  }));

  const spinnerStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value}deg` }],
  }));

  const shimmerStyle = useAnimatedStyle(() => ({
    opacity: shimmerPulse.value,
  }));

  const contentFadeStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
  }));

  const gradientSpan = Math.ceil(Math.hypot(ringSize.width, ringSize.height)) + 40;

  function toggleCard(userId: string, defaultExpanded: boolean) {
    setExpandedOverrides((prev) => {
      const current = prev[userId] ?? defaultExpanded;
      return { ...prev, [userId]: !current };
    });
  }

  return (
    <View
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        if (width > 0 && height > 0) {
          setRingSize((prev) =>
            Math.abs(prev.width - width) > 8 || Math.abs(prev.height - height) > 8
              ? { width, height }
              : prev
          );
        }
      }}
      className="relative overflow-hidden rounded-2xl p-[1.5px]"
    >
      {/* Static glowing violet-to-emerald border in dark mode (when idle) */}
      {isDark && !isLoading ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
            <Defs>
              <LinearGradient id="triproomAuroraBorder" x1="0%" y1="0%" x2="100%" y2="100%">
                <Stop offset="0%" stopColor="#A5B4FC" stopOpacity="0.92" />
                <Stop offset="48%" stopColor="#818CF8" stopOpacity="0.62" />
                <Stop offset="100%" stopColor="#34D399" stopOpacity="0.88" />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100" height="100" fill="url(#triproomAuroraBorder)" />
          </Svg>
        </View>
      ) : !isDark && !isLoading ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.border }]} />
      ) : null}

      {/* Animated rotating glow (blue, purple, pink, orange) — active ONLY while generating */}
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, glowWrapStyle, styles.center]}
      >
        <Animated.View
          style={[
            {
              width: gradientSpan,
              height: gradientSpan,
            },
            spinnerStyle,
          ]}
        >
          <Svg width={gradientSpan} height={gradientSpan}>
            <Defs>
              <LinearGradient id="triproomGlow" x1="0%" y1="0%" x2="100%" y2="100%">
                <Stop offset="0%" stopColor="#3B82F6" stopOpacity={isDark ? 0.95 : 0.85} />
                <Stop offset="33%" stopColor="#8B5CF6" stopOpacity={isDark ? 0.95 : 0.85} />
                <Stop offset="66%" stopColor="#EC4899" stopOpacity={isDark ? 0.95 : 0.85} />
                <Stop offset="100%" stopColor="#F97316" stopOpacity={isDark ? 0.95 : 0.85} />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width={gradientSpan} height={gradientSpan} fill="url(#triproomGlow)" />
          </Svg>
        </Animated.View>
      </Animated.View>

      {/* Inner translucent iridescent frosted glass in dark mode; solid card in light mode */}
      <View
        className={cn(
          'overflow-hidden gap-3.5 rounded-[14.5px] p-4',
          !isDark && 'bg-card'
        )}
        style={
          isDark
            ? [
                { backgroundColor: 'rgba(99, 102, 241, 0.16)' },
                Platform.OS === 'web' &&
                  ({
                    backdropFilter: 'blur(16px)',
                    WebkitBackdropFilter: 'blur(16px)',
                  } as unknown as ViewStyle),
              ]
            : undefined
        }
      >
        {isDark ? (
          <>
            <GlassSheenFill variant="aurora" />
            <GlassSpecularEdge variant="aurora" />
          </>
        ) : null}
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
                Platform.OS === 'android' ? { color: colors.secondary } : undefined
              }
              style={({ pressed }) => [
                {
                  borderColor: 'rgba(255, 255, 255, 0.34)',
                  backgroundColor: 'rgba(255, 255, 255, 0.12)',
                },
                (isOffline || isLoading) && { opacity: 0.55 },
                pressed && !isOffline && !isLoading && { opacity: 0.85 },
              ]}
              className="min-h-12 shrink-0 flex-row items-center gap-1.5 rounded-full border px-3.5 py-2"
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
            className="gap-2.5 border-t border-border pt-3"
          >
            <View className="h-4 w-36 rounded-md bg-muted" />
            <View className="h-5 w-4/5 rounded-md bg-muted" />
            <View className="h-4 w-3/5 rounded-md bg-muted" />
            <View className="mt-1 h-16 w-full rounded-xl bg-muted" />
            <View className="h-4 w-2/3 rounded-md bg-muted" />
          </Animated.View>
        ) : null}

        {summary && !isLoading ? (
          <Animated.View style={contentFadeStyle} className="gap-4 border-t border-border pt-3">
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

            {/* 2. How we got this */}
            <View className="gap-1.5 rounded-xl bg-muted p-3">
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

            {/* 3. One card per member ("You" first; others collapsed when > 4 members) */}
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
                    className="overflow-hidden rounded-xl border border-border bg-background"
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${card.displayName}. ${card.resultHeadline}`}
                      accessibilityState={{ expanded: isExpanded }}
                      onPress={() => toggleCard(card.userId, card.defaultExpanded)}
                      android_ripple={
                        Platform.OS === 'android' ? { color: colors.secondary } : undefined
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
                      {/* Result AND who pays/gives ALWAYS visible even when collapsed */}
                      <Text
                        variant="label"
                        style={{ fontVariant: ['tabular-nums'] }}
                        className={resultColorClass}
                      >
                        {card.resultHeadline}
                      </Text>
                    </Pressable>

                    {isExpanded && card.lineItems.length > 0 ? (
                      <View className="gap-1 border-t border-border bg-card px-3.5 py-2.5">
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
            <View className="gap-1 border-t border-border pt-3">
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
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
