/**
 * The design tokens (packages/ui/src/styles/theme.css) for what cannot read a CSS variable: the
 * emailed notices, and the Audit package's page header and footer, which Chromium prints apart
 * from the page's own style. Each is the theme's oklch value in sRGB, rounded to 8 bits a
 * channel; the dark border, white at 10%, is composited over the dark background. palette.test.ts
 * holds each equal to theme.css.
 */
export const palette = {
  light: {
    background: "#ffffff",
    foreground: "#0a0a0a",
    "muted-foreground": "#707070",
    border: "#e5e5e5",
    primary: "#171717",
    "primary-foreground": "#fafafa",
    warning: "#9a5505",
  },
  dark: {
    background: "#0a0a0a",
    foreground: "#fafafa",
    "muted-foreground": "#a1a1a1",
    border: "#232323",
    primary: "#e5e5e5",
    "primary-foreground": "#171717",
    warning: "#f5ae39",
  },
} as const;

export type Token = keyof typeof palette.light;

/** `--radius`, 0.625rem, in pixels, since mail clients disagree on the root font size. */
export const radius = "10px";
