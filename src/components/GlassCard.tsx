// GlassCard: the one glass style for the whole app. Needs Expo SDK 55+.
// npx expo install expo-blur expo-linear-gradient
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { type ComponentRef, ReactNode, RefObject } from 'react';
import { Platform, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';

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

type Props = {
  children: ReactNode;
  /** Ref of the <BlurTargetView> that wraps the screen background (Android). */
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  style?: StyleProp<ViewStyle>;
};

export function GlassCard({ children, blurTarget, style }: Props) {
  if (Platform.OS === 'web') {
    const web = {
      backgroundColor: GLASS.fill,
      backdropFilter: GLASS.webBlur,
      WebkitBackdropFilter: GLASS.webBlur, // iPhone Safari
    } as unknown as ViewStyle;
    return <View style={[styles.card, web, style]}>{children}</View>;
  }

  return (
    <BlurView
      blurTarget={blurTarget}
      blurMethod="dimezisBlurViewSdk31Plus" // Android 11 and older: no blur, tint only
      blurReductionFactor={4.3} // Android blur radius: 30 / 4.3 = about 7
      intensity={GLASS.intensity}
      tint="default"
      style={[styles.card, style]}
    >
      {children}
    </BlurView>
  );
}

/** The "Trip summary" card with the gradient outline. */
export function AIGlassCard({ children, blurTarget, style }: Props) {
  return (
    <LinearGradient
      colors={GLASS.aiBorder}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.gradient, style]}
    >
      {/* dark base so the gradient shows only as a 1px outline */}
      <View style={styles.aiBase}>
        <GlassCard blurTarget={blurTarget} style={styles.aiInner}>
          {children}
        </GlassCard>
      </View>
    </LinearGradient>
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
  gradient: { borderRadius: GLASS.radius, padding: 1 },
  aiBase: { borderRadius: GLASS.radius - 1, backgroundColor: '#1D2F3E', overflow: 'hidden' },
  aiInner: { borderWidth: 0, borderRadius: GLASS.radius - 1 },
});
