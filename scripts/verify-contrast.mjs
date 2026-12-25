import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Verifies WCAG 2.1 contrast ratios for all Trail theme tokens defined in src/constants/theme.ts.
 * Fails with exit code 1 if any required pair does not meet its threshold.
 */
function parseThemePalette(source, mode) {
  const blockRegex = new RegExp(`${mode}:\\s*\\{([\\s\\S]*?)\\n  \\},`);
  const blockMatch = source.match(blockRegex);
  if (!blockMatch) {
    throw new Error(`Could not find ${mode} palette in src/constants/theme.ts`);
  }
  const palette = {};
  const pairRegex = /(\w+):\s*'(#[0-9A-Fa-f]{6})'/g;
  for (const match of blockMatch[1].matchAll(pairRegex)) {
    palette[match[1]] = match[2];
  }
  return palette;
}

function luminance(hex) {
  const channels = hex
    .slice(1)
    .match(/../g)
    .map((part) => parseInt(part, 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = luminance(hexA);
  const l2 = luminance(hexB);
  const brightest = Math.max(l1, l2);
  const darkest = Math.min(l1, l2);
  return (brightest + 0.05) / (darkest + 0.05);
}

const themePath = resolve(process.cwd(), 'src/constants/theme.ts');
const source = readFileSync(themePath, 'utf8');
const light = parseThemePalette(source, 'light');
const dark = parseThemePalette(source, 'dark');

const checks = [
  ['bg / text', 'background', 'foreground', 4.5],
  ['card / text', 'card', 'cardForeground', 4.5],
  ['bg / muted text', 'background', 'mutedForeground', 4.5],
  ['card / muted text', 'card', 'mutedForeground', 4.5],
  ['muted / muted text', 'muted', 'mutedForeground', 4.5],
  ['secondary / text', 'secondary', 'secondaryForeground', 4.5],
  ['secondary / muted text', 'secondary', 'mutedForeground', 4.5],
  ['primary btn / fg', 'primary', 'primaryForeground', 4.5],
  ['bg / primary text', 'background', 'primary', 4.5],
  ['card / primary text', 'card', 'primary', 4.5],
  ['owed btn / fg', 'owed', 'owedForeground', 4.5],
  ['bg / owed text', 'background', 'owed', 4.5],
  ['card / owed text', 'card', 'owed', 4.5],
  ['destructive btn / fg', 'destructive', 'destructiveForeground', 4.5],
  ['bg / destructive text', 'background', 'destructive', 4.5],
  ['card / destructive text', 'card', 'destructive', 4.5],
  ['bg / input border', 'background', 'inputBorder', 3.0],
  ['card / input border', 'card', 'inputBorder', 3.0],
  ['bg / focus ring', 'background', 'ring', 3.0],
  ['card / focus ring', 'card', 'ring', 3.0],
  ['disabled bg / fg (exempt check)', 'disabled', 'disabledForeground', 0],
  ['bg / divider (decorative)', 'background', 'border', 0],
  ['card / divider (decorative)', 'card', 'border', 0],
];

let failed = 0;

for (const [modeName, palette] of [
  ['Light', light],
  ['Dark', dark],
]) {
  console.log(`\n=== Trail ${modeName} Mode ===`);
  for (const [label, bgKey, fgKey, min] of checks) {
    const bg = palette[bgKey];
    const fg = palette[fgKey];
    if (!bg || !fg) {
      console.error(`FAIL | ${label} | missing token ${bgKey}/${fgKey}`);
      failed += 1;
      continue;
    }
    const ratio = contrastRatio(bg, fg);
    const formatted = `${ratio.toFixed(2)}:1`;
    let status = 'INFO';
    if (min > 0) {
      if (ratio >= min) {
        status = ratio >= 7 ? 'PASS AAA' : 'PASS AA';
      } else {
        status = `FAIL (<${min}:1)`;
        failed += 1;
      }
    }
    console.log(`${status.padEnd(12)} | ${label.padEnd(32)} | ${bg} / ${fg} | ${formatted}`);
  }
}

if (failed > 0) {
  console.error(`\nContrast verification failed: ${failed} pair(s) below threshold.`);
  process.exit(1);
}

console.log('\nAll required Trail contrast pairs passed WCAG 2.1 thresholds.');
