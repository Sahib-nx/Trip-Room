import { type ComponentRef, useRef, useState, useSyncExternalStore } from 'react';
import { Image } from 'expo-image';
import { Redirect } from 'expo-router';
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CalendarIcon,
  CheckSquareIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  LeaveIcon,
  MountainIcon,
  PinIcon,
  ShareIcon,
} from '@/components/AlpineIcons';
import { AppLogo } from '@/components/AppLogo';
import { GlassCard as NewGlassCard } from '@/components/GlassCard';
import {
  AlpineBackground,
  AuroraEmeraldPillFill,
  GlassBlurFill,
  GlassCard,
  innerGlassStyle,
} from '@/components/GlassComponents';
import { MemberAvatar, StackedMemberAvatars } from '@/components/MemberAvatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDivider, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { AiSummaryCard } from '@/features/balances/AiSummaryCard';
import { buildStructuredTripSummary } from '@/features/balances/summaryModel';
import { formatPaise } from '@/features/expenses/money';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';

const TRIP_COVER_ALPINE = require('../../assets/images/trip-cover-alpine.jpg');

type PreviewScreen = 'trips' | 'balances' | 'expenses' | 'members' | 'checklist' | 'new' | 'profile';

const SCREENS: readonly { id: PreviewScreen; label: string }[] = [
  { id: 'trips', label: 'Trips' },
  { id: 'balances', label: 'Bal' },
  { id: 'expenses', label: 'Exp' },
  { id: 'members', label: 'Mem' },
  { id: 'checklist', label: 'List' },
  { id: 'new', label: 'New' },
  { id: 'profile', label: 'Prof' },
];

const SAMPLE_EXPENSES = [
  {
    id: 'e1',
    title: 'Hgggg',
    amount_paise: 100000,
    payment_source: 'member' as const,
    paid_by: 'dev',
    kitty_holder_id: null,
    is_personal: false,
    deleted_at: null,
    date: '26 Dec 2026',
    myShare: 50000,
    splits: [
      { user_id: 'sahib', amount_paise: 50000 },
      { user_id: 'dev', amount_paise: 50000 },
    ],
  },
  {
    id: 'e2',
    title: 'BGAg',
    amount_paise: 200000,
    payment_source: 'member' as const,
    paid_by: 'sahib',
    kitty_holder_id: null,
    is_personal: false,
    deleted_at: null,
    date: '26 Dec 2026',
    myShare: 100000,
    splits: [
      { user_id: 'sahib', amount_paise: 100000 },
      { user_id: 'dev', amount_paise: 100000 },
    ],
  },
];

const SAMPLE_SUMMARY = buildStructuredTripSummary({
  memberIds: ['sahib', 'dev'],
  expenses: SAMPLE_EXPENSES,
  kittyContributions: [],
  settlements: [],
  currentUserId: 'sahib',
  getPlainName: (id) => (id === 'sahib' ? 'Sahib' : 'Dev Craft'),
  forShare: false,
  closingLine: 'Good journeys feel lighter when friends trust each other along the way.',
  closingSource: 'ai',
});

const emptySubscribe = () => () => {};

/**
 * Dev-only live UI preview route (`/preview`).
 * Strictly disabled in production builds (`!__DEV__`) and never linked from production UI.
 */
export default function DevPreviewScreen() {
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => Platform.OS !== 'web'
  );
  if (!__DEV__) {
    return <Redirect href="/" />;
  }
  if (!isClient) {
    return null;
  }
  return <DevPreviewContent />;
}

function DevPreviewContent() {
  const { colors, isDark, preference, setPreference } = useAppTheme();
  const insets = useSafeAreaInsets();
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);
  const [screen, setScreen] = useState<PreviewScreen>('balances');
  const [expenseFilter, setExpenseFilter] = useState<'all' | 'paid_by_me' | 'from_kitty' | 'kitty'>('all');
  const [newTripType, setNewTripType] = useState<'trip' | 'trek' | 'camp'>('trip');
  const [showAi, setShowAi] = useState(false);

  return (
    <AlpineBackground blurTargetRef={blurTargetRef}>
      <SafeAreaView style={{ flex: 1, backgroundColor: 'transparent' }} edges={['top', 'left', 'right']}>
        {/* Fixed-height compact dev preview switcher bar (never expands on RN Web) */}
        <View
          style={{
            height: 40,
            flexShrink: 0,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: 6,
            borderBottomWidth: 1,
            borderBottomColor: isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.08)',
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, flex: 1, flexWrap: 'nowrap' }}>
            {SCREENS.map((s) => {
              const active = screen === s.id;
              return (
                <Pressable
                  key={s.id}
                  onPress={() => setScreen(s.id)}
                  className={cn(
                    'rounded-full px-2 py-1',
                    active ? 'bg-primary' : 'bg-card/60'
                  )}
                >
                  <Text
                    className={cn(
                      'text-[10.5px] font-semibold',
                      active ? 'text-white' : 'text-foreground'
                    )}
                  >
                    {s.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            onPress={() => setPreference(isDark ? 'light' : 'dark')}
            className="ml-1 rounded-full border border-border bg-card/60 px-2 py-1"
          >
            <Text className="text-[11px] font-semibold text-foreground">
              {isDark ? '☀' : '☾'}
            </Text>
          </Pressable>
        </View>

        {screen === 'trips' ? (
          <ScrollView className="flex-1 bg-transparent" contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }}>
            <View className="flex-row items-center justify-between gap-3">
              <View className="min-w-0 flex-1 flex-row items-center gap-3">
                {isDark ? (
                  <View className="shrink-0 items-center justify-center">
                    <MountainIcon size={32} color="#5EEAD4" strokeWidth={2} />
                  </View>
                ) : (
                  <AppLogo variant="badge" size={38} />
                )}
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text variant="title">Trips</Text>
                  <View className="flex-row items-center gap-1">
                    <PinIcon size={13} color={colors.mutedForeground} />
                    <Text variant="muted">Sahib · @sahib_06</Text>
                  </View>
                </View>
              </View>
              <MemberAvatar name="Sahib" size={48} highlightRing={isDark} />
            </View>

            <View className="flex-row gap-2.5">
              <Button label="+ New trip" className="min-w-0 flex-1 px-3" onPress={() => {}} />
              <Button label="Join with code" variant="outline" className="min-w-0 flex-1 px-3" onPress={() => {}} />
            </View>

            <View className="flex-row items-center gap-1.5 pt-1">
              <Text variant="heading">Your trips</Text>
              <MountainIcon size={16} color={colors.mutedForeground} strokeWidth={1.7} />
            </View>

            <GlassCard>
              <View className="flex-row items-center gap-3.5">
                {isDark ? (
                  <Image
                    source={TRIP_COVER_ALPINE}
                    style={{ width: 88, height: 88, borderRadius: 16 }}
                    contentFit="cover"
                  />
                ) : null}
                <View className="min-w-0 flex-1 gap-2">
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="min-w-0 flex-1 gap-1">
                      <Text variant="heading" className="text-[20px] leading-6">
                        Lidwas
                      </Text>
                      <View className="flex-row items-center gap-1.5">
                        <CalendarIcon size={14} color={colors.mutedForeground} />
                        <Text variant="muted">Trip · 26 Dec 2026</Text>
                      </View>
                    </View>
                    {isDark ? (
                      <View
                        style={{
                          borderColor: 'rgba(255, 255, 255, 0.28)',
                          backgroundColor: 'rgba(255, 255, 255, 0.14)',
                        }}
                        className="h-9 w-9 shrink-0 items-center justify-center rounded-full border"
                      >
                        <ArrowRightIcon size={15} color={colors.foreground} />
                      </View>
                    ) : null}
                  </View>
                  <View className="flex-row flex-wrap items-center justify-between gap-2">
                    <View className="flex-row items-center gap-2">
                      <StackedMemberAvatars
                        members={[
                          { userId: 'dev', displayName: 'Dev Craft' },
                          { userId: 'sahib', displayName: 'Sahib' },
                        ]}
                        totalCount={2}
                        max={2}
                        size={24}
                      />
                      <Text variant="muted">2 Members</Text>
                    </View>
                    <View
                      style={
                        isDark
                          ? {
                              borderColor: 'rgba(255, 255, 255, 0.28)',
                              backgroundColor: 'rgba(255, 255, 255, 0.14)',
                            }
                          : undefined
                      }
                      className="rounded-full border border-border px-3 py-0.5"
                    >
                      <Text variant="mono" className="text-foreground">
                        Active
                      </Text>
                    </View>
                  </View>
                </View>
              </View>
            </GlassCard>
          </ScrollView>
        ) : null}

        {screen === 'balances' || screen === 'expenses' || screen === 'checklist' ? (
          <View className="flex-1">
            {/* Shared trip header + frosted pill tabs */}
            <View className={cn('flex-row items-start gap-2 px-4 py-3', !isDark && 'border-b border-border bg-background')}>
              <View
                style={
                  isDark
                    ? {
                        borderColor: 'rgba(255, 255, 255, 0.18)',
                        borderTopColor: 'rgba(255, 255, 255, 0.32)',
                        overflow: 'hidden',
                        ...(Platform.OS === 'web'
                          ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                          : null),
                      }
                    : undefined
                }
                className={cn('min-h-12 min-w-12 shrink-0 items-center justify-center', isDark ? 'h-12 w-12 rounded-full border' : 'rounded-lg')}
              >
                {isDark ? <GlassBlurFill /> : null}
                <View style={{ position: 'relative', zIndex: 1 }}>
                  <ArrowLeftIcon size={20} color={colors.foreground} />
                </View>
              </View>
              <View className="min-w-0 flex-1 gap-0.5 pt-1.5">
                <Text variant="heading">Lidwas</Text>
                <Text variant="muted">Trip · 26 Dec 2026</Text>
              </View>
              <Pressable
                onPress={() => setScreen('members')}
                style={
                  isDark
                    ? {
                        borderColor: 'rgba(255, 255, 255, 0.18)',
                        borderTopColor: 'rgba(255, 255, 255, 0.32)',
                        overflow: 'hidden',
                        ...(Platform.OS === 'web'
                          ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                          : null),
                      }
                    : undefined
                }
                className={cn('min-h-12 flex-row items-center gap-2 border px-3', isDark ? 'rounded-full' : 'rounded-lg border-input bg-card')}
              >
                {isDark ? <GlassBlurFill /> : null}
                <View style={{ position: 'relative', zIndex: 1 }} className="flex-row items-center gap-2">
                  <StackedMemberAvatars
                    members={[
                      { userId: 'dev', displayName: 'Dev Craft' },
                      { userId: 'sahib', displayName: 'Sahib' },
                    ]}
                    totalCount={2}
                    max={2}
                    size={22}
                  />
                  <Text variant="label">Members (2)</Text>
                </View>
              </Pressable>
            </View>

            <View
              style={
                isDark
                  ? {
                      borderColor: 'rgba(255, 255, 255, 0.18)',
                      borderTopColor: 'rgba(255, 255, 255, 0.32)',
                      overflow: 'hidden',
                      ...(Platform.OS === 'web'
                        ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                        : null),
                    }
                  : undefined
              }
              className={cn('flex-row', isDark ? 'mx-4 mb-2 rounded-full border p-1' : 'border-b border-border bg-card')}
            >
              {isDark ? <GlassBlurFill /> : null}
              {(['checklist', 'expenses', 'balances'] as const).map((tab) => {
                const selected = screen === tab;
                const label = tab === 'checklist' ? 'Checklist' : tab === 'expenses' ? 'Expenses' : 'Balances';
                return (
                  <Pressable
                    key={tab}
                    onPress={() => setScreen(tab)}
                    style={{ position: 'relative', zIndex: 1 }}
                    className={cn('min-h-12 flex-1 items-center justify-center overflow-hidden px-2', isDark ? 'rounded-full' : cn('border-b-2', selected ? 'border-primary' : 'border-transparent'))}
                  >
                    {isDark && selected ? <AuroraEmeraldPillFill /> : null}
                    <Text
                      variant="label"
                      style={
                        isDark && selected
                          ? { color: '#FFFFFF', fontWeight: '600', position: 'relative', zIndex: 1 }
                          : { position: 'relative', zIndex: 1 }
                      }
                      className={selected ? (isDark ? '' : 'text-primary') : isDark ? 'text-foreground/85' : 'text-muted-foreground'}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {screen === 'balances' ? (
              <ScrollView className="flex-1 bg-transparent" contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 112 }}>
                <NewGlassCard blurTarget={blurTargetRef}>
                  <CardContent className="gap-3">
                    <View className="items-center gap-1">
                      <Text
                        style={{
                          fontSize: 20,
                          lineHeight: 26,
                          fontVariant: ['tabular-nums'],
                        }}
                        className="text-center font-bold text-primary"
                      >
                        Dev Craft pays you ₹500.00
                      </Text>
                    </View>
                    <View className="items-center border-t border-white/15 pt-3">
                      <View style={innerGlassStyle} className="min-h-12 flex-row items-center gap-2 rounded-full px-5 py-2.5">
                        <Text variant="label">Mark cash received</Text>
                        <ArrowRightIcon size={16} color={colors.foreground} />
                      </View>
                    </View>
                  </CardContent>
                </NewGlassCard>

                <Text variant="label" className="text-muted-foreground">Members</Text>
                <NewGlassCard blurTarget={blurTargetRef} style={{ padding: 0 }}>
                  {[
                    { name: 'You', status: 'Gets back ₹500.00', color: 'text-primary' },
                    { name: 'Dev Craft', status: 'Pays ₹500.00', color: 'text-owed' },
                  ].map((m, idx) => (
                    <View key={m.name} className={cn('flex-row items-center gap-3 px-4 py-3', idx === 0 && 'border-b border-border')}>
                      <MemberAvatar name={m.name} size={42} />
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text variant="heading">{m.name}</Text>
                        <Text variant="label" style={{ fontVariant: ['tabular-nums'] }} className={m.color}>{m.status}</Text>
                      </View>
                      <View style={innerGlassStyle} className="flex-row items-center gap-1.5 rounded-full px-3.5 py-2">
                        <Text variant="label">Details</Text>
                        <ArrowRightIcon size={14} color={colors.foreground} />
                      </View>
                    </View>
                  ))}
                </NewGlassCard>

                <NewGlassCard blurTarget={blurTargetRef} style={{ padding: 0 }}>
                  <View className="min-h-14 flex-row items-center justify-between gap-3 px-4 py-3.5">
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text variant="heading">How is this calculated?</Text>
                      <Text variant="muted" style={{ fontVariant: ['tabular-nums'] }}>Total spent: ₹3,000.00</Text>
                    </View>
                    <View className="flex-row items-center gap-1 rounded-full border border-primary/40 bg-primary/15 px-3.5 py-1.5">
                      <Text variant="label" className="text-primary">Show</Text>
                      <ChevronRightIcon size={14} color={colors.primary} />
                    </View>
                  </View>
                </NewGlassCard>

                <AiSummaryCard
                  summary={showAi ? SAMPLE_SUMMARY : null}
                  isLoading={false}
                  isOutdated={false}
                  isOffline={false}
                  errorMessage={null}
                  onSummarize={() => setShowAi((v) => !v)}
                  blurTarget={blurTargetRef}
                />
              </ScrollView>
            ) : null}

            {screen === 'expenses' ? (
              <ScrollView className="flex-1 bg-transparent" contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 112 }}>
                <Card className="p-3">
                  <CardContent className="gap-2">
                    <View className="flex-row items-stretch">
                      <View className="flex-1 items-center gap-0.5 px-1">
                        <Text className="text-center text-xs font-medium text-muted-foreground">Trip total</Text>
                        <Text style={{ fontVariant: ['tabular-nums'] }} className="text-[15px] font-bold text-foreground">₹3,000</Text>
                      </View>
                      <View className="w-px bg-border" />
                      <View className="flex-1 items-center gap-0.5 px-1">
                        <Text className="text-center text-xs font-medium text-muted-foreground">I spent</Text>
                        <Text style={{ fontVariant: ['tabular-nums'] }} className="text-[15px] font-bold text-primary">₹2,000</Text>
                      </View>
                      <View className="w-px bg-border" />
                      <View className="flex-1 items-center gap-0.5 px-1">
                        <Text className="text-center text-xs font-medium text-muted-foreground">My share</Text>
                        <Text style={{ fontVariant: ['tabular-nums'] }} className="text-[15px] font-bold text-owed">₹1,500</Text>
                      </View>
                    </View>
                    <View className="mt-1 h-2 flex-row overflow-hidden rounded-full bg-secondary/80">
                      <View style={{ width: '67%' }} className="h-full bg-primary" />
                      <View style={{ width: '33%' }} className="h-full bg-owed" />
                    </View>
                  </CardContent>
                </Card>

                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingRight: 4 }}>
                  {(
                    [
                      { value: 'all', label: 'All' },
                      { value: 'paid_by_me', label: 'Paid by me' },
                      { value: 'from_kitty', label: 'From kitty' },
                      { value: 'kitty', label: 'Kitty deposits' },
                    ] as const
                  ).map((f) => {
                    const selected = expenseFilter === f.value;
                    return (
                      <Pressable
                        key={f.value}
                        onPress={() => setExpenseFilter(f.value)}
                        style={[
                          { paddingHorizontal: 16, flexShrink: 0 },
                          isDark && !selected && {
                            borderColor: 'rgba(255, 255, 255, 0.18)',
                            borderTopColor: 'rgba(255, 255, 255, 0.32)',
                            ...(Platform.OS === 'web'
                              ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                              : null),
                          },
                          isDark && selected && { borderColor: 'rgba(214, 255, 240, 0.45)' },
                        ]}
                        className={cn(
                          'min-h-12 flex-row items-center justify-center gap-1.5 overflow-hidden border py-2',
                          isDark ? 'rounded-full' : 'rounded-lg',
                          selected ? 'bg-transparent' : isDark ? 'bg-transparent' : 'border-input bg-card'
                        )}
                      >
                        {isDark && selected ? <AuroraEmeraldPillFill /> : null}
                        {isDark && !selected ? <GlassBlurFill /> : null}
                        <View style={isDark ? { position: 'relative', zIndex: 1 } : undefined} className="flex-row items-center gap-1.5">
                          {isDark && !selected ? (
                            <View className={cn('h-1.5 w-1.5 rounded-full', f.value === 'paid_by_me' ? 'bg-primary' : 'bg-muted-foreground')} />
                          ) : null}
                          <Text
                            style={isDark && selected ? { color: '#FFFFFF', fontWeight: '600' } : undefined}
                            className={cn('text-sm font-semibold', selected ? (isDark ? '' : 'text-white') : 'text-foreground')}
                          >
                            {f.label}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </ScrollView>

                {SAMPLE_EXPENSES.map((exp) => (
                  <GlassCard key={exp.id} className="py-3.5">
                    <View className="flex-row items-center gap-3">
                      <MemberAvatar
                        name={exp.paid_by === 'sahib' ? 'Sahib' : 'Dev Craft'}
                        size={42}
                      />
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text variant="heading">{exp.title}</Text>
                        <Text className="text-[13px] leading-[18px] text-muted-foreground">
                          Paid by {exp.paid_by === 'sahib' ? 'You' : 'Dev Craft'} · {exp.date}
                        </Text>
                        <Text variant="muted" className="text-primary">
                          Your share: {formatPaise(exp.myShare)}
                        </Text>
                      </View>
                      <Text variant="heading" style={{ fontVariant: ['tabular-nums'] }}>
                        {formatPaise(exp.amount_paise)}
                      </Text>
                    </View>
                  </GlassCard>
                ))}

                <GlassCard className="py-3.5">
                  <View className="flex-row items-center gap-3">
                    <MemberAvatar name="Dev Craft" size={42} highlightRing />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text variant="label" className="text-primary">Kitty deposit</Text>
                      <Text className="text-[13px] leading-[18px] text-muted-foreground">
                        Dev Craft → held by You · 26 Dec 2026
                      </Text>
                    </View>
                    <Text variant="heading" className="text-primary" style={{ fontVariant: ['tabular-nums'] }}>
                      +₹1,000.00
                    </Text>
                  </View>
                </GlassCard>
              </ScrollView>
            ) : null}

            {screen === 'checklist' ? (
              <ScrollView className="flex-1 bg-transparent" contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 112 }}>
                {[
                  { name: 'Camping tent', qty: 1, status: 'PACKED', who: 'Sahib' },
                  { name: 'Headlamps', qty: 2, status: 'NEEDED', who: null },
                ].map((it) => (
                  <GlassCard key={it.name} className="py-3.5">
                    <View className="flex-row items-center gap-3">
                      <View className={cn('h-10 w-10 items-center justify-center rounded-xl border', it.status === 'PACKED' ? 'border-primary/50 bg-primary/15' : 'border-owed/40 bg-owed/15')}>
                        <CheckSquareIcon size={18} color={it.status === 'PACKED' ? colors.primary : colors.owed} />
                      </View>
                      <View className="flex-1 gap-1">
                        <Text variant="heading">{it.name} ×{it.qty}</Text>
                        <View className="flex-row items-center gap-2">
                          <View className={cn('rounded-full px-2 py-0.5', it.status === 'PACKED' ? 'bg-primary' : 'bg-owed')}>
                            <Text variant="mono" className={it.status === 'PACKED' ? 'text-primary-foreground' : 'text-owed-foreground'}>{it.status}</Text>
                          </View>
                          {it.who ? <Text variant="muted">{it.who}</Text> : null}
                        </View>
                      </View>
                      {!it.who ? <Button label="I'll bring it" onPress={() => {}} /> : null}
                    </View>
                  </GlassCard>
                ))}
              </ScrollView>
            ) : null}

            {/* Floating + Add pill with bottom fade */}
            <View
              pointerEvents="box-none"
              style={{ paddingBottom: Math.max(insets.bottom, 14) }}
              className="absolute right-0 bottom-0 left-0 px-4 pt-6"
            >
              {isDark ? (
                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                  <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
                    <Defs>
                      <LinearGradient id="prevFooterFade" x1="0%" y1="0%" x2="0%" y2="100%">
                        <Stop offset="0%" stopColor="#040B0D" stopOpacity="0" />
                        <Stop offset="48%" stopColor="#040B0D" stopOpacity="0.72" />
                        <Stop offset="100%" stopColor="#040B0D" stopOpacity="0.96" />
                      </LinearGradient>
                    </Defs>
                    <Rect x="0" y="0" width="100" height="100" fill="url(#prevFooterFade)" />
                  </Svg>
                </View>
              ) : null}
              <Button label={screen === 'checklist' ? '+ Add item' : '+ Add'} size="lg" onPress={() => {}} />
            </View>
          </View>
        ) : null}

        {screen === 'members' ? (
          <View className="flex-1">
            <View className="flex-row items-center gap-3 px-4 py-2.5">
              <Pressable
                onPress={() => setScreen('balances')}
                style={
                  isDark
                    ? {
                        borderColor: 'rgba(255, 255, 255, 0.18)',
                        borderTopColor: 'rgba(255, 255, 255, 0.32)',
                        overflow: 'hidden',
                        ...(Platform.OS === 'web'
                          ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                          : null),
                      }
                    : undefined
                }
                className={cn('min-h-12 min-w-12 items-center justify-center', isDark && 'h-12 w-12 rounded-full border')}
              >
                {isDark ? <GlassBlurFill /> : null}
                <View style={{ position: 'relative', zIndex: 1 }}>
                  <ArrowLeftIcon size={20} color={colors.foreground} />
                </View>
              </Pressable>
              <Text variant="heading">Members &amp; invite</Text>
            </View>
            <ScrollView className="flex-1 bg-transparent" contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }}>
              <Card>
                <CardHeader>
                  <View className="flex-row items-center gap-2">
                    <Text variant="heading">Members (2)</Text>
                    <View className="h-2.5 w-2.5 rounded-full bg-primary" />
                  </View>
                  <Text variant="muted">UPI IDs are visible only to people sharing this trip.</Text>
                </CardHeader>
                <CardContent className="gap-0">
                  <View className="flex-row items-center gap-3 py-1">
                    <MemberAvatar name="Dev Craft" size={44} highlightRing />
                    <View className="flex-1 gap-0.5">
                      <Text variant="label">Dev Craft</Text>
                      <Text variant="muted">@devcraft</Text>
                    </View>
                    <View className="rounded-full border border-primary/60 bg-primary/15 px-3 py-1">
                      <Text variant="mono" className="font-bold text-primary">ADMIN</Text>
                    </View>
                  </View>
                  <CardDivider />
                  <View className="flex-row items-center gap-3 py-1">
                    <MemberAvatar name="Sahib" size={44} />
                    <View className="flex-1 gap-0.5">
                      <Text variant="label">Sahib (you)</Text>
                      <Text variant="muted">@sahib_06</Text>
                    </View>
                    <View className="rounded-full border border-border bg-secondary/80 px-3 py-1">
                      <Text variant="mono" className="text-muted-foreground">YOU</Text>
                    </View>
                  </View>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <Text variant="heading">Invite link &amp; QR code</Text>
                  <View className="flex-row items-center gap-1.5">
                    <ClockIcon size={14} color={colors.mutedForeground} />
                    <Text variant="muted">Expires 02/01/2027, 08:30:10</Text>
                  </View>
                </CardHeader>
                <CardContent className="gap-4">
                  <View
                    style={{
                      alignSelf: 'center',
                      width: 202,
                      height: 202,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                    className={cn(
                      'rounded-2xl border bg-white',
                      isDark ? 'border-white/25' : 'border-border'
                    )}
                  >
                    <QRCode value="triproom://invite/QH6CCFWK" size={172} color="#1A1E1B" backgroundColor="#FFFFFF" />
                  </View>
                  <View style={innerGlassStyle} className="flex-row items-center justify-between rounded-full px-4 py-3">
                    <View className="flex-1 items-center gap-0.5 pl-6">
                      <Text variant="mono" className="text-muted-foreground">SHORT INVITE CODE</Text>
                      <Text variant="heading" style={{ fontVariant: ['tabular-nums'], letterSpacing: 1 }}>QH6C-CFWK</Text>
                    </View>
                    <CopyIcon size={18} color={colors.mutedForeground} />
                  </View>
                </CardContent>
              </Card>

              <Pressable
                style={{
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: 'rgba(214, 255, 240, 0.45)',
                  justifyContent: 'center',
                  alignItems: 'center',
                  shadowColor: '#6BD3B0',
                  shadowOffset: { width: 0, height: 4 },
                  shadowOpacity: 0.35,
                  shadowRadius: 14,
                  elevation: 8,
                }}
                className="min-h-14 flex-row items-center justify-center gap-2 overflow-hidden rounded-full px-5 py-3"
              >
                <AuroraEmeraldPillFill />
                <View style={{ position: 'relative', zIndex: 1 }} className="flex-row items-center gap-2">
                  <ShareIcon size={18} color="#FFFFFF" />
                  <Text style={{ color: '#FFFFFF', fontWeight: '600' }} className="text-base">
                    Share invite (link, code &amp; APK)
                  </Text>
                </View>
              </Pressable>

              <Pressable
                style={{ backgroundColor: 'rgba(239, 68, 68, 0.16)', borderColor: 'rgba(248, 113, 113, 0.5)' }}
                className="min-h-14 flex-row items-center justify-center gap-2 rounded-full border px-5 py-3"
              >
                <LeaveIcon size={18} color={colors.destructive} />
                <Text className="text-base font-semibold text-destructive">Leave trip</Text>
              </Pressable>
            </ScrollView>
          </View>
        ) : null}

        {screen === 'new' ? (
          <View className="flex-1">
            <View className="flex-row items-center gap-3 px-4 py-2.5">
              <Pressable
                onPress={() => setScreen('trips')}
                style={
                  isDark
                    ? {
                        borderColor: 'rgba(255, 255, 255, 0.18)',
                        borderTopColor: 'rgba(255, 255, 255, 0.32)',
                        overflow: 'hidden',
                        ...(Platform.OS === 'web'
                          ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                          : null),
                      }
                    : undefined
                }
                className={cn('min-h-12 min-w-12 items-center justify-center', isDark && 'h-12 w-12 rounded-full border')}
              >
                {isDark ? <GlassBlurFill /> : null}
                <View style={{ position: 'relative', zIndex: 1 }}>
                  <ArrowLeftIcon size={20} color={colors.foreground} />
                </View>
              </Pressable>
              <Text variant="heading">New trip</Text>
            </View>
            <ScrollView className="flex-1 bg-transparent" contentContainerStyle={{ padding: 16, gap: 14 }}>
              <Card>
                <CardContent className="gap-4">
                  <Input
                    label="Trip name"
                    value="Kedarkantha Winter Trek"
                    onChangeText={() => {}}
                    placeholder="e.g. Kedarkantha Winter Trek"
                  />
                  <View className="gap-1.5">
                    <Text variant="label">Type</Text>
                    <View
                      style={isDark ? innerGlassStyle : undefined}
                      className={cn(
                        'flex-row p-1',
                        isDark ? 'rounded-full' : 'gap-2 rounded-lg bg-muted'
                      )}
                    >
                      {(['trip', 'trek', 'camp'] as const).map((opt) => {
                        const selected = newTripType === opt;
                        return (
                          <Pressable
                            key={opt}
                            onPress={() => setNewTripType(opt)}
                            className={cn(
                              'min-h-12 flex-1 items-center justify-center overflow-hidden px-2',
                              isDark ? 'rounded-full' : 'rounded-md',
                              selected && !isDark && 'bg-primary'
                            )}
                          >
                            {isDark && selected ? <AuroraEmeraldPillFill /> : null}
                            <Text
                              variant="label"
                              style={isDark && selected ? { color: '#FFFFFF' } : undefined}
                              className={selected ? (isDark ? 'font-bold' : 'text-primary-foreground') : 'text-foreground'}
                            >
                              {opt[0].toUpperCase() + opt.slice(1)}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                  <Input label="Start date" value="2026-12-26" onChangeText={() => {}} placeholder="YYYY-MM-DD" />
                  <Input label="End date" value="2026-12-29" onChangeText={() => {}} placeholder="YYYY-MM-DD" />
                  <Button label="Create trip" size="lg" onPress={() => {}} />
                </CardContent>
              </Card>
            </ScrollView>
          </View>
        ) : null}

        {screen === 'profile' ? (
          <View className="flex-1">
            <View className="flex-row items-center gap-3 px-4 py-2.5">
              <Pressable
                onPress={() => setScreen('trips')}
                style={
                  isDark
                    ? {
                        borderColor: 'rgba(255, 255, 255, 0.18)',
                        borderTopColor: 'rgba(255, 255, 255, 0.32)',
                        overflow: 'hidden',
                        ...(Platform.OS === 'web'
                          ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                          : null),
                      }
                    : undefined
                }
                className={cn('min-h-12 min-w-12 items-center justify-center', isDark && 'h-12 w-12 rounded-full border')}
              >
                {isDark ? <GlassBlurFill /> : null}
                <View style={{ position: 'relative', zIndex: 1 }}>
                  <ArrowLeftIcon size={20} color={colors.foreground} />
                </View>
              </Pressable>
              <Text variant="heading">Profile</Text>
            </View>
            <ScrollView className="flex-1 bg-transparent" contentContainerStyle={{ padding: 16, gap: 14 }}>
              <Card>
                <CardHeader>
                  <Text variant="heading">@sahib_06</Text>
                  <Text variant="muted">sahib@example.com</Text>
                </CardHeader>
                <CardContent className="gap-3">
                  <Input label="Display name" value="Sahib" onChangeText={() => {}} placeholder="Your name" />
                  <View className="flex-row gap-2">
                    <Button label="Change photo" variant="outline" className="flex-1" onPress={() => {}} />
                    <Button label="Remove" variant="outline" onPress={() => {}} />
                  </View>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <Text variant="heading">Appearance</Text>
                  <Text variant="muted">Active: {preference} mode.</Text>
                </CardHeader>
                <CardContent>
                  <View style={isDark ? innerGlassStyle : undefined} className="flex-row rounded-full p-1">
                    {(['system', 'light', 'dark'] as const).map((opt) => {
                      const selected = preference === opt;
                      return (
                        <Pressable
                          key={opt}
                          onPress={() => setPreference(opt)}
                          className="min-h-12 flex-1 items-center justify-center overflow-hidden rounded-full px-2"
                        >
                          {selected && isDark ? <AuroraEmeraldPillFill /> : null}
                          <Text
                            variant="label"
                            style={isDark && selected ? { color: '#FFFFFF' } : undefined}
                            className={selected ? (isDark ? 'font-bold' : 'text-primary') : 'text-foreground'}
                          >
                            {opt[0].toUpperCase() + opt.slice(1)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </CardContent>
              </Card>
            </ScrollView>
          </View>
        ) : null}
      </SafeAreaView>
    </AlpineBackground>
  );
}
