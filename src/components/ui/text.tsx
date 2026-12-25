import { Text as RNText, type TextProps as RNTextProps } from 'react-native';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const textVariants = cva('text-foreground', {
  variants: {
    variant: {
      default: 'text-base leading-6 font-normal',
      title: 'text-2xl leading-8 font-bold tracking-tight',
      heading: 'text-lg leading-6 font-semibold',
      label: 'text-sm leading-5 font-semibold',
      muted: 'text-sm leading-5 text-muted-foreground',
      mono: 'text-xs leading-4 font-medium tracking-wide',
      money: 'text-2xl leading-8 font-bold',
    },
  },
  defaultVariants: {
    variant: 'default',
  },
});

export interface TextProps extends RNTextProps, VariantProps<typeof textVariants> {
  className?: string;
}

export function Text({ className, variant, style, ...props }: TextProps) {
  const moneyStyle =
    variant === 'money' ? [{ fontVariant: ['tabular-nums'] as const }, style] : style;

  return (
    <RNText
      className={cn(textVariants({ variant }), className)}
      style={moneyStyle}
      {...props}
    />
  );
}
