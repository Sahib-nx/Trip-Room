import { memo, useEffect, useState } from 'react';
import { useIsFocused } from 'expo-router';
import { AppState, type LayoutChangeEvent, StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import Svg, {
  Defs,
  LinearGradient,
  Mask,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';

export const AI_BLOB_COLORS = [
  '#4DB8B0', // teal
  '#8A6FE0', // purple
  '#E07AA8', // pink
  '#5A8CF0', // blue
] as const;

const BASE_COLOR = '#1D2F3E';
const IDLE_DURATION_MS = 9000;
const GENERATING_DURATION_MS = 4000;
const REDUCED_MOTION_PHASE = 0.08;

interface BlobSpriteProps {
  id: string;
  color: string;
  size: number;
  cardWidth: number;
  cardHeight: number;
  phaseOffset: number;
  progress: SharedValue<number>;
}

/**
 * One static radial-gradient SVG blob wrapped in an `<Animated.View>`.
 * Only GPU-accelerated transforms (`translateX`, `translateY`, `scaleX`, `scaleY`, `rotate`)
 * animate per frame — zero SVG re-rasterization, smooth even on tall 10-member cards on cheap Androids.
 */
const FloatingBlob = memo(function FloatingBlob({
  id,
  color,
  size,
  cardWidth,
  cardHeight,
  phaseOffset,
  progress,
}: BlobSpriteProps) {
  const half = size / 2;
  const cx = cardWidth / 2 - half;
  const cy = cardHeight / 2 - half;
  const rx = cardWidth * 0.49;
  const ry = cardHeight * 0.49;

  const animatedStyle = useAnimatedStyle(() => {
    const t = (progress.value + phaseOffset) % 1;
    const angle = t * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    // Superellipse path keeps blobs gliding smoothly along all 4 edges & corners.
    const nx = (cos >= 0 ? 1 : -1) * Math.pow(Math.abs(cos), 0.72);
    const ny = (sin >= 0 ? 1 : -1) * Math.pow(Math.abs(sin), 0.72);

    const stretchWave = Math.sin(angle * 2 + phaseOffset * 4);
    const pulse = 0.94 + 0.14 * Math.cos(angle * 3 + phaseOffset * 2);

    return {
      transform: [
        { translateX: cx + nx * rx },
        { translateY: cy + ny * ry },
        { rotate: `${Math.sin(angle) * 28}deg` },
        { scaleX: (1.12 + 0.28 * stretchWave) * pulse },
        { scaleY: (1.06 - 0.18 * stretchWave) * pulse },
      ],
    };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: 'absolute',
          left: 0,
          top: 0,
          width: size,
          height: size,
        },
        animatedStyle,
      ]}
    >
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <RadialGradient id={id} cx="50%" cy="50%" rx="50%" ry="50%">
            <Stop offset="0%" stopColor={color} stopOpacity="0.92" />
            <Stop offset="26%" stopColor={color} stopOpacity="0.62" />
            <Stop offset="52%" stopColor={color} stopOpacity="0.28" />
            <Stop offset="76%" stopColor={color} stopOpacity="0.09" />
            <Stop offset="100%" stopColor={color} stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill={`url(#${id})`} />
      </Svg>
    </Animated.View>
  );
});

/**
 * Static SVG soft-edge mask veil drawn over the drifting blobs and behind card text.
 * Uses a `<Mask>` whose edges fade smoothly from black (blobs visible near perimeter)
 * to white (calm `#1D2F3E` interior so text stays crisp at any card height).
 */
const SoftEdgeMaskVeil = memo(function SoftEdgeMaskVeil({
  width,
  height,
  borderRadius,
}: {
  width: number;
  height: number;
  borderRadius: number;
}) {
  const featherX = Math.max(16, Math.min(width * 0.26, 52));
  const featherY = Math.max(16, Math.min(height * 0.42, 52));

  return (
    <Svg
      pointerEvents="none"
      width={width}
      height={height}
      style={StyleSheet.absoluteFill}
    >
      <Defs>
        <LinearGradient id="aiEdgeLeft" x1="0%" y1="0%" x2="100%" y2="0%">
          <Stop offset="0%" stopColor="#000000" stopOpacity="1" />
          <Stop offset="45%" stopColor="#777777" stopOpacity="0.65" />
          <Stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </LinearGradient>
        <LinearGradient id="aiEdgeRight" x1="100%" y1="0%" x2="0%" y2="0%">
          <Stop offset="0%" stopColor="#000000" stopOpacity="1" />
          <Stop offset="45%" stopColor="#777777" stopOpacity="0.65" />
          <Stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </LinearGradient>
        <LinearGradient id="aiEdgeTop" x1="0%" y1="0%" x2="0%" y2="100%">
          <Stop offset="0%" stopColor="#000000" stopOpacity="1" />
          <Stop offset="45%" stopColor="#777777" stopOpacity="0.65" />
          <Stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </LinearGradient>
        <LinearGradient id="aiEdgeBottom" x1="0%" y1="100%" x2="0%" y2="0%">
          <Stop offset="0%" stopColor="#000000" stopOpacity="1" />
          <Stop offset="45%" stopColor="#777777" stopOpacity="0.65" />
          <Stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </LinearGradient>
        <Mask
          id="aiCalmCenterMask"
          maskUnits="userSpaceOnUse"
          x="0"
          y="0"
          width={width}
          height={height}
        >
          {/* White = keep calm center veil; black = let edge blobs glow through */}
          <Rect x="0" y="0" width={width} height={height} fill="#FFFFFF" />
          <Rect x="0" y="0" width={featherX} height={height} fill="url(#aiEdgeLeft)" />
          <Rect
            x={width - featherX}
            y="0"
            width={featherX}
            height={height}
            fill="url(#aiEdgeRight)"
          />
          <Rect x="0" y="0" width={width} height={featherY} fill="url(#aiEdgeTop)" />
          <Rect
            x="0"
            y={height - featherY}
            width={width}
            height={featherY}
            fill="url(#aiEdgeBottom)"
          />
        </Mask>
      </Defs>

      <Rect
        x="0"
        y="0"
        width={width}
        height={height}
        rx={borderRadius}
        ry={borderRadius}
        fill={BASE_COLOR}
        fillOpacity={0.92}
        mask="url(#aiCalmCenterMask)"
      />
    </Svg>
  );
});

export interface AiEdgeGlowProps {
  /** Speeds orbit from ~9s/round to ~4s/round while generating. */
  isGenerating?: boolean;
  /** False when scrolled out of view; pauses animation. */
  isVisible?: boolean;
  borderRadius: number;
}

/**
 * Gemini-style soft floating edge glow for AI cards.
 * - 4 radial-gradient SVG blobs drifting around the rounded card edges
 * - Static SVG `<Mask>` keeps the interior calm and text readable at any height
 * - Pauses when off screen, unfocused, backgrounded, or reduced motion is enabled
 * - Never blocks taps (`pointerEvents="none"`)
 */
export function AiEdgeGlow({
  isGenerating = false,
  isVisible = true,
  borderRadius,
}: AiEdgeGlowProps) {
  const isFocused = useIsFocused();
  const reducedMotion = useReducedMotion();
  const [isAppActive, setIsAppActive] = useState(AppState.currentState === 'active');
  const [size, setSize] = useState({ width: 0, height: 0 });

  const progress = useSharedValue(REDUCED_MOTION_PHASE);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setIsAppActive(state === 'active');
    });
    return () => sub.remove();
  }, []);

  const hasSize = size.width > 0 && size.height > 0;
  const shouldAnimate =
    hasSize && isFocused && isAppActive && isVisible && !reducedMotion;

  useEffect(() => {
    if (!shouldAnimate) {
      cancelAnimation(progress);
      if (reducedMotion) {
        progress.value = REDUCED_MOTION_PHASE;
      }
      return;
    }

    const duration = isGenerating ? GENERATING_DURATION_MS : IDLE_DURATION_MS;
    const start = progress.value;
    progress.value = withRepeat(
      withTiming(start + 1, { duration, easing: Easing.linear }),
      -1,
      false
    );

    return () => {
      cancelAnimation(progress);
    };
  }, [shouldAnimate, isGenerating, reducedMotion, progress]);

  function handleLayout(event: LayoutChangeEvent) {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height }
      );
    }
  }

  // Size blobs generously for both compact (~82px tall) and 10-member (~1000px tall) cards.
  const blobSize = Math.round(
    Math.max(150, Math.min(280, Math.min(size.width, size.height) * 0.95 + 75))
  );

  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      onLayout={handleLayout}
      style={[
        StyleSheet.absoluteFill,
        {
          borderRadius,
          overflow: 'hidden',
          backgroundColor: BASE_COLOR,
        },
      ]}
    >
      {hasSize ? (
        <>
          {AI_BLOB_COLORS.map((color, idx) => (
            <FloatingBlob
              key={color}
              id={`aiBlobGrad${idx}`}
              color={color}
              size={blobSize}
              cardWidth={size.width}
              cardHeight={size.height}
              phaseOffset={idx * 0.25}
              progress={progress}
            />
          ))}
          <SoftEdgeMaskVeil
            width={size.width}
            height={size.height}
            borderRadius={borderRadius}
          />
        </>
      ) : null}
    </View>
  );
}
