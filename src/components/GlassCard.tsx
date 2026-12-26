// GlassCard: the one glass style for the whole app. Needs Expo SDK 55+.
// npx expo install expo-blur expo-linear-gradient
import { BlurView } from 'expo-blur';
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
} from 'react';
import { Platform, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';

import { AiEdgeGlow } from './AiEdgeGlow';

export const GLASS = {
  radius: 14,
  fill: 'rgba(255,255,255,0.09)',
  border: 'rgba(255,255,255,0.24)',
  webBlur: 'blur(7px)',
  intensity: 30, // native: tint="default" adds about 9% white at this value
  aiBorder: ['#4D8784', '#665E97'] as const, // teal to purple
  green: '#52A884',
  orange: '#C89F66',
  teal: '#57AA9F',
};

export type BlurTargetRef = RefObject<ComponentRef<typeof View> | null>;

/** Provides the screen's `<BlurTargetView>` ref from `<AlpineBackground>` to every `<GlassCard>`. */
export const BlurTargetContext = createContext<BlurTargetRef | undefined>(undefined);

/** Tracks whether we are already inside a `<GlassCard>` so inner elements use a flat fill (no blur inside blur). */
export const InsideGlassContext = createContext(false);

/** Faint white ripple color for rounded Pressables on dark glass surfaces. */
export const GLASS_RIPPLE = { color: 'rgba(255,255,255,0.14)', borderless: false } as const;

type Props = {
  children: ReactNode;
  /** Optional ref override for `<BlurTargetView>` (defaults to `<AlpineBackground>` context). */
  blurTarget?: BlurTargetRef;
  /** Use real blur (default true for larger cards). Set false for rows, chips, buttons, back buttons, and banners. */
  blur?: boolean;
  className?: string;
  style?: StyleProp<ViewStyle>;
};

export function GlassCard({ children, blurTarget, blur = true, className, style }: Props) {
  const contextBlurTarget = useContext(BlurTargetContext);
  const isNested = useContext(InsideGlassContext);
  const resolvedTarget = blurTarget ?? contextBlurTarget;

  // No blur on small controls/rows/banners, and never nest a BlurView inside another glass surface.
  if (!blur || isNested) {
    return (
      <View className={className} style={[styles.card, styles.flat, style]}>
        <InsideGlassContext.Provider value={true}>{children}</InsideGlassContext.Provider>
      </View>
    );
  }

  if (Platform.OS === 'web') {
    const web = {
      backgroundColor: GLASS.fill,
      backdropFilter: GLASS.webBlur,
      WebkitBackdropFilter: GLASS.webBlur, // iPhone Safari
    } as unknown as ViewStyle;
    return (
      <View className={className} style={[styles.card, web, style]}>
        <InsideGlassContext.Provider value={true}>{children}</InsideGlassContext.Provider>
      </View>
    );
  }

  return (
    <BlurView
      blurTarget={resolvedTarget}
      blurMethod="dimezisBlurViewSdk31Plus" // Android 11 and older: no blur, tint only
      blurReductionFactor={4.3} // Android blur radius: 30 / 4.3 = about 7
      intensity={GLASS.intensity}
      tint="default"
      className={className}
      style={[styles.card, style]}
    >
      <InsideGlassContext.Provider value={true}>{children}</InsideGlassContext.Provider>
    </BlurView>
  );
}

type AIGlassCardProps = Props & {
  /** Speeds up the floating edge blobs while generating a summary. */
  isGenerating?: boolean;
  /** False when scrolled off screen; pauses the floating edge blobs. */
  isVisible?: boolean;
};

/** The "Trip summary" card with Gemini-style soft floating edge blobs (no lines/strokes, no BlurView for blobs). */
export function AIGlassCard({
  children,
  isGenerating = false,
  isVisible = true,
  style,
}: AIGlassCardProps) {
  return (
    <View style={[styles.aiCard, style]}>
      <AiEdgeGlow
        isGenerating={isGenerating}
        isVisible={isVisible}
        borderRadius={GLASS.radius}
      />
      <View style={styles.aiContent}>
        <InsideGlassContext.Provider value={true}>{children}</InsideGlassContext.Provider>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: GLASS.radius,
    borderWidth: 1,
    borderColor: GLASS.border,
    overflow: 'hidden', // required for rounded blur
    padding: 14,
  },
  flat: {
    backgroundColor: GLASS.fill,
  },
  aiCard: {
    borderRadius: GLASS.radius,
    borderWidth: 1,
    borderColor: GLASS.border,
    backgroundColor: '#1D2F3E',
    overflow: 'hidden',
    position: 'relative',
  },
  aiContent: {
    padding: 14,
    position: 'relative',
    zIndex: 1,
  },
});
