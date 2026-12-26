import { type ReactNode, useCallback, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { GLASS, InsideGlassContext } from '@/components/GlassCard';
import { GlassModalCloseContext } from '@/components/GlassSheet';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';

const DARK_SHADE = 'rgba(0,0,0,0.2)';
const LIGHT_SHADE = 'rgba(0,0,0,0.5)';
const DARK_PANEL = 'rgba(29,47,62,0.92)';

export interface GlassDialogProps {
  visible: boolean;
  onClose: () => void;
  /** True when user has typed something; triggers an inline "Discard changes?" prompt inside the same Modal. */
  isDirty?: boolean;
  /** True while an action is running; blocks tap-outside and back dismissal. */
  isBusy?: boolean;
  /** Set false to disallow dismissing outside/back. */
  dismissible?: boolean;
  discardTitle?: string;
  discardMessage?: string;
  panelClassName?: string;
  panelStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
}

/**
 * Shared centered confirmation / input dialog:
 * - Dark mode: shade `rgba(0,0,0,0.2)`, panel `rgba(29,47,62,0.92)` with `GLASS.border` (no BlurView in Modal).
 * - Light mode: unchanged flat `bg-card` + `border-border` + `rgba(0,0,0,0.5)` shade.
 * - Close via tap outside or Android back (blocked while `isBusy` or `!dismissible`).
 * - Inline "Discard changes?" confirmation rendered inside the SAME Modal (never stacked).
 * - KeyboardAvoidingView keeps focused inputs above the soft keyboard.
 */
export function GlassDialog({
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
}: GlassDialogProps) {
  const { isDark } = useAppTheme();
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);

  const canDismiss = dismissible && !isBusy;
  const effectiveShowDiscard = visible && showDiscardConfirm;

  const requestClose = useCallback(() => {
    if (!canDismiss) return;
    if (showDiscardConfirm) {
      setShowDiscardConfirm(false);
      return;
    }
    Keyboard.dismiss();
    if (isDirty) {
      setShowDiscardConfirm(true);
      return;
    }
    onClose();
  }, [canDismiss, showDiscardConfirm, isDirty, onClose]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={requestClose}
    >
      <KeyboardAvoidingView
        style={{
          flex: 1,
          justifyContent: 'center',
          paddingHorizontal: 20,
          backgroundColor: isDark ? DARK_SHADE : LIGHT_SHADE,
        }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={canDismiss ? 'Close dialog' : undefined}
          accessible={canDismiss}
          style={StyleSheet.absoluteFill}
          onPress={canDismiss ? requestClose : undefined}
        />

        <View
          accessibilityViewIsModal
          style={[
            isDark
              ? {
                  backgroundColor: DARK_PANEL,
                  borderColor: GLASS.border,
                  borderWidth: 1,
                  borderRadius: GLASS.radius,
                }
              : null,
            panelStyle,
          ]}
          className={cn(
            'max-h-[88%] gap-4 overflow-hidden p-5',
            !isDark && 'rounded-2xl border border-border bg-card',
            panelClassName
          )}
        >
          <InsideGlassContext.Provider value={isDark}>
            <GlassModalCloseContext.Provider value={requestClose}>
              {effectiveShowDiscard ? (
                <View className="gap-3">
                  <Text variant="heading">{discardTitle}</Text>
                  <Text variant="muted">{discardMessage}</Text>
                  <View className="flex-row gap-2.5 pt-1">
                    <Button
                      label="Keep editing"
                      variant="secondary"
                      onPress={() => setShowDiscardConfirm(false)}
                      className="flex-1"
                    />
                    <Button
                      label="Discard"
                      variant="destructive"
                      onPress={() => {
                        setShowDiscardConfirm(false);
                        onClose();
                      }}
                      className="flex-1"
                    />
                  </View>
                </View>
              ) : (
                children
              )}
            </GlassModalCloseContext.Provider>
          </InsideGlassContext.Provider>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
