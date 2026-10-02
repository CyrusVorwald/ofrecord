import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { palette, radius } from "./palette.ts";

/**
 * The palette equals theme.css in both modes. The conversion is the one in packages/ui's
 * contrast.test.ts (oklch to linear sRGB by Björn Ottosson's OKLab matrices, gamma-encoded and
 * rounded to 8 bits a channel, a colour with alpha composited over its surface in gamma sRGB),
 * repeated here because the service may not import packages/ui.
 */
const theme = readFileSync(new URL("../../ui/src/styles/theme.css", import.meta.url), "utf8");

function block(selector: string): Map<string, string> {
  const start = theme.indexOf(`\n${selector} {`);
  const body = theme.slice(theme.indexOf("{", start) + 1, theme.indexOf("}", start));
  return new Map(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1] as string, m[2] as string]),
  );
}

const encode = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** A theme colour as gamma sRGB channels from 0 to 1, with its alpha. */
function oklch(value: string): { rgb: number[]; alpha: number } {
  const m = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+)%)?\)$/.exec(value);
  if (!m) throw new Error(`Not an oklch colour: ${value}`);
  const [L, C, H] = [Number(m[1]), Number(m[2]), (Number(m[3]) * Math.PI) / 180];
  const a = C * Math.cos(H);
  const b = C * Math.sin(H);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return {
    rgb: [
      4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s,
    ].map((v) => Math.round(encode(Math.min(1, Math.max(0, v))) * 255) / 255),
    alpha: m[4] === undefined ? 1 : Number(m[4]) / 100,
  };
}

const hex = (rgb: number[]) =>
  `#${rgb
    .map((c) =>
      Math.round(c * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

describe("palette", () => {
  for (const [mode, selector] of [
    ["light", ":root"],
    ["dark", ".dark"],
  ] as const) {
    it(`equals theme.css in ${mode} mode`, () => {
      const tokens = new Map([...block(":root"), ...(mode === "dark" ? block(".dark") : [])]);
      const background = oklch(tokens.get("background") as string).rgb;
      for (const [token, value] of Object.entries(palette[mode])) {
        const { rgb, alpha } = oklch(tokens.get(token) as string);
        const over = rgb.map((c, i) => c * alpha + (background[i] as number) * (1 - alpha));
        expect([selector, token, value]).toEqual([selector, token, hex(over)]);
      }
    });
  }

  it("takes the radius from --radius at 16 px to the rem", () => {
    expect(radius).toBe(
      `${Number(/^([\d.]+)rem$/.exec(block(":root").get("radius") ?? "")?.[1]) * 16}px`,
    );
  });

  it("is the only place the service writes a colour", () => {
    const named = "white|black|gr[ae]y|silver|red|green|blue|yellow|orange|purple|pink|navy|teal";
    const colour = new RegExp(
      `#[0-9a-f]{3,8}\\b|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\(|(?:color|background|bgcolor|border[\\w-]*|fill|stroke|outline)\\s*[:=]\\s*["']?(?:${named})\\b`,
      "gi",
    );
    // The Audit package's print style declares the tokens as theme.css does and is held to it by
    // its own test, so it is the one other place a colour is written.
    const source = new URL("./", import.meta.url);
    const found: string[] = [];
    for (const file of readdirSync(source, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file === "palette.ts") continue;
      let text = readFileSync(new URL(file, source), "utf8");
      if (file === "audit-package/html.ts") text = text.replace(/const STYLE = `[^`]*`;/, "");
      for (const m of text.matchAll(colour)) {
        found.push(`${file}: ${m[0]}`);
      }
    }
    expect(found).toEqual([]);
  });
});
