/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { badgeVariants } from "../components/badge.tsx";
import { buttonVariants } from "../components/button.tsx";

/**
 * The palette meets WCAG 2.2 AA in both modes: 4.5:1 for every text pair the product uses and
 * 3:1 for a focus ring and a control's border (non-text contrast), and for a reader whose system asks
 * for more contrast, 7:1 for text and 4.5:1 for an edge or ring. Colours are read from
 * theme.css, converted from oklch to linear sRGB (Björn Ottosson's OKLab matrices), and weighed by
 * WCAG relative luminance; a colour with alpha is composited over its surface in gamma sRGB, and
 * every colour is rounded to 8 bits a channel, as a browser paints it and axe reads it.
 */
const theme = readFileSync(new URL("./theme.css", import.meta.url), "utf8");

/** The rules a reader whose system asks for more contrast gets on top (`prefers-contrast: more`). */
const MORE = "@media (prefers-contrast: more) {";
const more = theme.slice(theme.indexOf(MORE));

function block(selector: string, within = theme): Map<string, string> {
  const start = within.indexOf(`\n${selector} {`);
  if (start < 0) return new Map();
  const body = within.slice(within.indexOf("{", start) + 1, within.indexOf("}", start));
  return new Map(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1] as string, m[2] as string]),
  );
}

/**
 * The tokens in force in a mode: `.dark` sits on the root, so what it leaves out is `:root`'s; with
 * `more`, the more-contrast rules of the mode on top.
 */
const tokensOf = (selector: string, withMore = false) => {
  const base =
    selector === ":root" ? block(":root") : new Map([...block(":root"), ...block(selector)]);
  if (!withMore) return base;
  const nested = (name: string) => block(`  ${name}`, more);
  return new Map([...base, ...nested(":root"), ...(selector === ":root" ? [] : nested(selector))]);
};

type Rgb = [number, number, number];
interface Colour {
  rgb: Rgb;
  alpha: number;
}

function oklch(value: string): Colour {
  const m = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+)%)?\)$/.exec(value);
  if (!m) throw new Error(`Not an oklch colour: ${value}`);
  const [L, C, H] = [Number(m[1]), Number(m[2]), (Number(m[3]) * Math.PI) / 180];
  const a = C * Math.cos(H);
  const b = C * Math.sin(H);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => byte(Math.min(1, Math.max(0, v)));
  return {
    rgb: [
      clamp(4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s),
      clamp(-1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s),
      clamp(-0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s),
    ],
    alpha: m[4] === undefined ? 1 : Number(m[4]) / 100,
  };
}

const encode = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const decode = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const byte = (v: number) => decode(Math.round(encode(v) * 255) / 255);

/** `colour` painted over the opaque `surface`, at `alpha` on top of the colour's own. */
function over(colour: Colour, surface: Rgb, alpha = 1): Rgb {
  const a = colour.alpha * alpha;
  return colour.rgb.map((c, i) =>
    byte(decode(encode(c) * a + encode(surface[i] as number) * (1 - a))),
  ) as Rgb;
}

const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const ratio = (x: Rgb, y: Rgb) => {
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/**
 * A pair of tokens: `on` drawn over `under`. With `tint`, `under` is painted over that surface at
 * the alpha the badge recipe of `under` gives it in the mode.
 */
interface Pair {
  on: string;
  under: string;
  min: number;
  tint?: string;
}

const TEXT = 4.5;
/** A control's edge and focus ring, which more contrast raises to 4.5:1. */
const EDGES = ["ring", "input", "sidebar-ring", "border", "sidebar-border"];
const NON_TEXT = 3;
/** Each `--X-foreground` is text on `--X`, as shadcn names them; `--foreground` is on the page. */
const onTheirOwn: Pair[] = [...block(":root").keys()]
  .filter((name) => name.endsWith("foreground"))
  .map((on) => ({ on, under: on.replace(/-?foreground$/, "") || "background", min: TEXT }));
/** Pairs that follow no naming convention. */
const pairs: Pair[] = [
  ...onTheirOwn,
  { on: "foreground", under: "card", min: TEXT },
  // Muted text over every surface it is drawn on: a page, a card, a menu, a selected row, a hover,
  // and the sidebar's frame and its current and hovered item.
  ...[
    "background",
    "card",
    "popover",
    "muted",
    "accent",
    "secondary",
    "sidebar",
    "sidebar-accent",
  ].map((under) => ({ on: "muted-foreground", under, min: TEXT })),
  ...["destructive", "success", "warning", "brand"].flatMap((c) =>
    ["background", "card"].map((under) => ({ on: c, under, min: TEXT })),
  ),
  // The count of what waits on the reader stands in the brand on the sidebar.
  { on: "brand", under: "sidebar", min: TEXT },
  // shadcn's destructive badge sets the colour as text on its own tint; success, warning, and the
  // brand follow it. A selected row is muted, and its badges keep their tint over it.
  ...["destructive", "success", "warning", "brand"].flatMap((c) =>
    ["background", "card", "muted"].map((tint) => ({ on: c, under: c, min: TEXT, tint })),
  ),
  // A field's and an outlined button's edge at rest (`--input`), and focused (`--ring`).
  ...["ring", "input"].flatMap((c) =>
    ["background", "card"].map((under) => ({ on: c, under, min: NON_TEXT })),
  ),
  // Focus moves a control's edge from `--input` to `--ring`, a change the eye must see.
  { on: "ring", under: "input", min: 1.5 },
  { on: "sidebar-ring", under: "sidebar", min: NON_TEXT },
  // The command palette marks its highlighted item with a bar in `--ring`.
  { on: "ring", under: "popover", min: NON_TEXT },
  // A solid ring drawn inside a row on its hover, its tint, and the sidebar's current item, and a
  // field's edge at rest in a popover.
  ...["muted", "accent", "sidebar-accent"].map((under) => ({
    on: "ring",
    under,
    min: NON_TEXT,
  })),
  { on: "input", under: "popover", min: NON_TEXT },
  // An Insight's bars, dots, and lines are graphics on the page (wave 6).
  ...["chart-1", "chart-2", "chart-3", "chart-4", "chart-5", "chart-caution"].flatMap((c) =>
    ["background", "card"].map((under) => ({ on: c, under, min: NON_TEXT })),
  ),
];

/**
 * Edges more contrast also raises, a divider's and a panel's, which the normal set keeps faint: each
 * over every surface it sits on.
 */
const moreEdges: Pair[] = ["border", "sidebar-border", "input"].flatMap((on) =>
  ["background", "card", "sidebar", "muted"].map((under) => ({ on, under, min: NON_TEXT })),
);

describe.each([
  [":root", false],
  [".dark", false],
  [":root", true],
  [".dark", true],
])("the palette in %s, more contrast %s", (selector, withMore) => {
  const tokens = tokensOf(selector, withMore);
  // With more contrast asked for, text meets 7:1 (WCAG 1.4.6) and a control's edge and focus ring
  // 4.5:1; a chart's marks keep 3:1.
  const least = (min: number, on = "") =>
    !withMore ? min : min === TEXT ? 7 : min === NON_TEXT && EDGES.includes(on) ? 4.5 : min;
  const colour = (name: string) => {
    const value = tokens.get(name);
    if (!value) throw new Error(`${selector} does not define --${name}`);
    return oklch(value);
  };
  // A token with alpha, such as the dark `--input`, is painted over the page.
  const page = over(colour("background"), [1, 1, 1]);
  const opaque = (name: string): Rgb => over(colour(name), page);

  const tintAlpha = (name: string) => {
    const classes = badgeVariants({ variant: name as "success" }).split(" ");
    const at = (prefix: string) =>
      classes.find((c) => c.startsWith(`${prefix}bg-${name}/`))?.split("/")[1];
    return Number((selector === ".dark" && at("dark:")) || at("")) / 100;
  };

  // The destructive button's text over its own tint in each state, at rest (focus keeps it, adding
  // only a ring) and hovered or pressed, on the page and on the raised surfaces a dialog, a popover,
  // and a card draw it on (review R2-S3).
  const destructiveTint = (state: "rest" | "hover") => {
    const prefix = `${selector === ".dark" ? "dark:" : ""}${state === "hover" ? "hover:" : ""}bg-destructive/`;
    const tint = buttonVariants({ variant: "destructive" })
      .split(" ")
      .find((c) => c.startsWith(prefix));
    return Number(tint?.slice(prefix.length)) / 100;
  };
  // A dialog's acts sit in its footer, on --muted; an alert dialog's on --muted at 50% over
  // --popover (spot check R3-6).
  const surfaceOf = (under: string): Rgb =>
    under === "muted/50 over popover"
      ? over(colour("muted"), opaque("popover"), 0.5)
      : opaque(under);
  it.each(
    (["rest", "hover"] as const).flatMap((state) =>
      ["background", "card", "popover", "muted", "muted/50 over popover"].map((under) => ({
        state,
        under,
      })),
    ),
  )(
    "--destructive over the destructive button's $state tint on --$under meets 4.5:1",
    ({ state, under }) => {
      const surface = over(colour("destructive"), surfaceOf(under), destructiveTint(state));
      expect(ratio(over(colour("destructive"), surface), surface)).toBeGreaterThanOrEqual(
        least(TEXT),
      );
    },
  );

  it.each(withMore ? [...pairs, ...moreEdges] : pairs)(
    "--$on over --$under meets $min:1",
    ({ on, under, min, tint }) => {
      const alpha = tint ? tintAlpha(under) : 1;
      const surface = tint ? over(colour(under), opaque(tint), alpha) : opaque(under);
      expect(ratio(over(colour(on), surface), surface)).toBeGreaterThanOrEqual(least(min, on));
    },
  );
});

describe("more contrast", () => {
  it("raises in each mode the tokens it names, and only tokens :root defines", () => {
    const light = block(":root");
    for (const name of ["  :root", "  .dark"]) {
      const raised = block(name, more);
      expect(raised.size, name).toBeGreaterThan(5);
      for (const token of raised.keys()) expect(light.has(token), `${name} --${token}`).toBe(true);
    }
  });
});

describe.each([":root", ".dark"])("a PDF page's highlights in %s", (selector) => {
  const tokens = tokensOf(selector);
  const paper = oklch(tokens.get("pdf-page") as string).rgb;
  // A highlight is multiplied onto the page, so the page's black text stays black on it.
  it.each(["pdf-selection", "pdf-search-match", "pdf-search-match-active"])(
    "--%s keeps black text at 4.5:1",
    (name) => {
      const highlight = over(oklch(tokens.get(name) as string), paper);
      expect(ratio([0, 0, 0], highlight)).toBeGreaterThanOrEqual(TEXT);
    },
  );
  // The active match's outline sets it apart from the page and from its own highlight.
  it.each(["pdf-page", "pdf-search-match-active"])(
    "--pdf-search-match-outline stands out from --%s at 3:1",
    (name) => {
      const outline = oklch(tokens.get("pdf-search-match-outline") as string).rgb;
      const beside = over(oklch(tokens.get(name) as string), paper);
      expect(ratio(outline, beside)).toBeGreaterThanOrEqual(NON_TEXT);
    },
  );
});

describe("the theme", () => {
  it("maps every --color-* to a variable :root defines", () => {
    const inline = theme.slice(theme.indexOf("@theme inline"), theme.indexOf("\n}\n"));
    const used = [...inline.matchAll(/--color-[\w-]+:\s*var\(--([\w-]+)\)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(20);
    const light = block(":root");
    for (const name of used) expect(light.has(name as string), `:root --${name}`).toBe(true);
  });

  it("overrides in .dark only what :root defines, and no PDF token, which is paper in both", () => {
    const [light, dark] = [block(":root"), block(".dark")];
    expect(dark.size).toBeGreaterThan(20);
    for (const name of dark.keys()) expect(light.has(name), `.dark --${name}`).toBe(true);
    expect([...dark.keys()].filter((name) => name.startsWith("pdf-"))).toEqual([]);
  });
});
