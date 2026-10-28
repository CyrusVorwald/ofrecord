/**
 * The design tokens (packages/ui/src/styles/theme.css) for what cannot read a CSS variable: the
 * emailed notices, and the Audit package's page header and footer, which Chromium prints apart
 * from the page's own style. Each is the theme's oklch value in sRGB, rounded to 8 bits a
 * channel, and a colour with alpha composited over the background. palette.test.ts
 * holds each equal to theme.css.
 */
export const palette = {
  light: {
    background: "#ffffff",
    foreground: "#13161d",
    "muted-foreground": "#656971",
    border: "#e3e4e9",
    primary: "#1c1f27",
    "primary-foreground": "#f9fafc",
    warning: "#9a5505",
  },
  dark: {
    background: "#0e0f13",
    foreground: "#f0f2f4",
    "muted-foreground": "#9ea1a9",
    border: "#24262b",
    primary: "#e6e8ec",
    "primary-foreground": "#14161c",
    warning: "#f5ae39",
  },
} as const;

export type Token = keyof typeof palette.light;

/** `--radius`, 0.5rem, in pixels, since mail clients disagree on the root font size. */
export const radius = "8px";
