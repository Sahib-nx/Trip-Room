import { type ComponentRef, type Ref, useEffect, useId, useState } from 'react';
import { TextInput, View, type TextInputProps } from 'react-native';

import { useUpdateGuard } from '@/features/updates/UpdateGuardContext';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import { Text } from './text';

export interface InputProps extends TextInputProps {
  ref?: Ref<ComponentRef<typeof TextInput>>;
  label: string;
  helperText?: string;
  error?: string | null;
  containerClassName?: string;
  inputClassName?: string;
}

/**
 * Field Ledger text input primitive.
 * - Always renders an explicit label above the field (never placeholder-only).
 * - Input border meets WCAG 3:1 contrast in both light (#878E87) and dark (#66756D).
 * - Minimum 48dp touch height and clear inline error alert.
 */
export function Input({
  ref,
  label,
  helperText,
  error,
  containerClassName,
  inputClassName,
  onFocus,
  onBlur,
  editable = true,
  accessibilityLabel,
  ...props
}: InputProps) {
  const { colors, isDark } = useAppTheme();
  const { setTyping } = useUpdateGuard();
  const inputId = useId();
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    setTyping(inputId, focused);
    return () => setTyping(inputId, false);
  }, [inputId, focused, setTyping]);

  return (
    <View className={cn('gap-1.5', containerClassName)}>
      <Text variant="label" className="text-foreground">
        {label}
      </Text>
      <TextInput
        ref={ref}
        editable={editable}
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ disabled: !editable }}
        placeholderTextColor={colors.mutedForeground}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        style={
          isDark
            ? {
                backgroundColor: editable
                  ? 'rgba(255, 255, 255, 0.12)'
                  : 'rgba(255, 255, 255, 0.06)',
                borderColor: error
                  ? colors.destructive
                  : focused
                    ? colors.ring
                    : 'rgba(255, 255, 255, 0.22)',
              }
            : undefined
        }
        className={cn(
          'min-h-12 border px-3.5 py-2.5 text-base leading-6 text-foreground',
          isDark ? 'rounded-xl' : 'rounded-lg bg-card',
          error
            ? 'border-destructive'
            : focused
              ? 'border-ring'
              : 'border-input',
          !editable && (isDark ? 'text-muted-foreground' : 'bg-muted text-muted-foreground'),
          inputClassName
        )}
        {...props}
      />
      {error ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="text-sm leading-5 text-destructive"
        >
          {error}
        </Text>
      ) : helperText ? (
        <Text variant="muted">{helperText}</Text>
      ) : null}
    </View>
  );
}
