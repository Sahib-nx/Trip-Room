import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GLASS, GLASS_RIPPLE, InsideGlassContext } from '@/components/GlassCard';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';

const DARK_SHADE = 'rgba(0,0,0,0.2)';
const LIGHT_SHADE = 'rgba(0,0,0,0.5)';
const DARK_PANEL = 'rgba(29,47,62,0.92)';

const DISMISS_DISTANCE = 96;
const DISMISS_VELOCITY = 0.65;

/** Optional hook for inner Cancel buttons to trigger the same busy/dirty close guard. */
export const GlassModalCloseContext = createContext<(() => void) | null>(null);

export function useGlassModalClose(fallback: () => void): () => void {
  const ctx = useContext(GlassModalCloseContext);
  return ctx ?? fallback;
}

export interface GlassSheetProps {
  visible: boolean;
  onClose: () => void;
  /** True when user has unsaved edits; triggers an inline "Discard changes?" prompt inside the same Modal. */
  isDirty?: boolean;
  /** True while saving/downloading/restarting; blocks all close paths. */
  isBusy?: boolean;
  /** Set false for forced updates; blocks tap-outside, back, and swipe-down. */
  dismissible?: boolean;
  discardTitle?: string;
  discardMessage?: string;
  /** Optional className for the sheet panel (e.g. max-h-[90%] gap-4). */
  panelClassName?: string;
  panelStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
}

/**
 * Shared bottom sheet modal:
 * - Dark mode: shade `rgba(0,0,0,0.2)`, panel `rgba(29,47,62,0.92)` with `GLASS.border` (no BlurView in Modal).
 * - Light mode: unchanged flat `bg-card` + `border-border` + `rgba(0,0,0,0.5)` shade.
 * - Close via tap outside, Android back, or swiping the handle down (PanResponder + Animated).
 * - Inline "Discard changes?" confirmation rendered inside the SAME Modal (never stacked).
 * - KeyboardAvoidingView keeps focused inputs above the soft keyboard.
 */
export function GlassSheet({
  visible,
  onClose,
  isDirty = false,
  isBusy = false,
  dismissible = true,
  discardTitle = 'Discard changes?',
  discardMessage = 'You have unsaved changes. Are you sure you want to close without saving?',
  panelClassName,
  panelStyle,
  children,
}: GlassSheetProps) {
  const insets = useSafeAreaInsets();
  const { isDark, colors } = useAppTheme();
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [translateY] = useState(() => new Animated.Value(0));

  const canDismiss = dismissible && !isBusy;
  const effectiveShowDiscard = visible && showDiscardConfirm;

  useEffect(() => {
    if (visible) {
      translateY.setValue(0);
    }
  }, [visible, translateY]);

  const snapBack = useCallback(() => {
    Animated.spring(translateY, {
      toValue: 0,
      useNativeDriver: true,
      bounciness: 4,
      speed: 18,
    }).start();
  }, [translateY]);

  const requestClose = useCallback(() => {
    if (!canDismiss) {
      snapBack();
      return;
    }
    if (showDiscardConfirm) {
      // Android back while discard prompt is open returns to editing.
      setShowDiscardConfirm(false);
      snapBack();
      return;
    }
    Keyboard.dismiss();
    if (isDirty) {
      snapBack();
      setShowDiscardConfirm(true);
      return;
    }
    onClose();
  }, [canDismiss, showDiscardConfirm, isDirty, onClose, snapBack]);

  const handleConfirmDiscard = useCallback(() => {
    setShowDiscardConfirm(false);
    translateY.setValue(0);
    onClose();
  }, [onClose, translateY]);

  const handleKeepEditing = useCallback(() => {
    setShowDiscardConfirm(false);
    snapBack();
  }, [snapBack]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => canDismiss && !effectiveShowDiscard,
        onMoveShouldSetPanResponder: (_, gesture) =>
          canDismiss &&
          !effectiveShowDiscard &&
          gesture.dy > 4 &&
          Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderMove: (_, gesture) => {
          if (!canDismiss) return;
          translateY.setValue(Math.max(0, gesture.dy));
        },
        onPanResponderRelease: (_, gesture) => {
          if (!canDismiss) {
            snapBack();
            return;
          }
          if (gesture.dy > DISMISS_DISTANCE || gesture.vy > DISMISS_VELOCITY) {
            if (isDirty) {
              snapBack();
              Keyboard.dismiss();
              setShowDiscardConfirm(true);
            } else {
              Animated.timing(translateY, {
                toValue: 480,
                duration: 180,
                useNativeDriver: true,
              }).start(({ finished }) => {
                if (finished) {
                  onClose();
                  translateY.setValue(0);
                }
              });
            }
          } else {
            snapBack();
          }
        },
        onPanResponderTerminate: () => {
          snapBack();
        },
      }),
    [canDismiss, effectiveShowDiscard, isDirty, onClose, snapBack, translateY]
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={requestClose}
    >
      <KeyboardAvoidingView
        style={{
          flex: 1,
          justifyContent: 'flex-end',
          backgroundColor: isDark ? DARK_SHADE : LIGHT_SHADE,
        }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={canDismiss ? 'Close sheet' : undefined}
          accessible={canDismiss}
          style={StyleSheet.absoluteFill}
          onPress={canDismiss ? requestClose : undefined}
        />

        <Animated.View
          accessibilityViewIsModal
          style={[
            {
              paddingBottom: Math.max(insets.bottom, 16),
              transform: [{ translateY }],
            },
            isDark
              ? {
                  backgroundColor: DARK_PANEL,
                  borderColor: GLASS.border,
                  borderTopWidth: 1,
                  borderLeftWidth: 1,
                  borderRightWidth: 1,
                }
              : null,
            panelStyle,
          ]}
          className={cn(
            'max-h-[92%] gap-4 rounded-t-3xl px-5 pt-2',
            !isDark && 'border-t border-border bg-card',
            panelClassName
          )}
        >
          {/* Swipe-down handle */}
          <View
            {...panResponder.panHandlers}
            hitSlop={{ top: 10, bottom: 10, left: 40, right: 40 }}
            style={styles.handleHitArea}
          >
            <View
              style={{
                width: 40,
                height: 4,
                borderRadius: 999,
                backgroundColor: isDark ? 'rgba(255,255,255,0.34)' : colors.border,
                opacity: canDismiss ? 1 : 0.35,
              }}
            />
          </View>

          <InsideGlassContext.Provider value={isDark}>
            <GlassModalCloseContext.Provider value={requestClose}>
              {children}
            </GlassModalCloseContext.Provider>
          </InsideGlassContext.Provider>

          {/* Inline "Discard changes?" confirmation inside the SAME Modal */}
          {effectiveShowDiscard ? (
            <View
              accessibilityViewIsModal
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: isDark ? 'rgba(6, 16, 22, 0.72)' : 'rgba(0, 0, 0, 0.45)',
                  borderTopLeftRadius: 24,
                  borderTopRightRadius: 24,
                },
              ]}
              className="justify-center px-5"
            >
              <Pressable
                accessible={false}
                style={StyleSheet.absoluteFill}
                onPress={handleKeepEditing}
                android_ripple={Platform.OS === 'android' ? GLASS_RIPPLE : undefined}
              />
              <View
                style={
                  isDark
                    ? {
                        backgroundColor: DARK_PANEL,
                        borderColor: GLASS.border,
                        borderWidth: 1,
                        borderRadius: GLASS.radius,
                      }
                    : undefined
                }
                className={cn(
                  'gap-3 p-5',
                  !isDark && 'rounded-2xl border border-border bg-card'
                )}
              >
                <Text variant="heading">{discardTitle}</Text>
                <Text variant="muted">{discardMessage}</Text>
                <View className="flex-row gap-2.5 pt-1">
                  <Button
                    label="Keep editing"
                    variant="secondary"
                    onPress={handleKeepEditing}
                    className="flex-1"
                  />
                  <Button
                    label="Discard"
                    variant="destructive"
                    onPress={handleConfirmDiscard}
                    className="flex-1"
                  />
                </View>
              </View>
            </View>
          ) : null}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  handleHitArea: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    marginBottom: -4,
  },
});
