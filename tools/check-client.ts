/**
 * What the built web app ships to the browser (docs/security.md, docs/client-architecture.md): no
 * zod and no contract text, since the client reads operations from a plain table and types the rest
 * away; no address of another origin but those named below, by http, https, ws, wss, or a
 * protocol-relative `//`, since the app contacts no outside origin; and cmdk's licence, which its
 * ported scoring must carry. Runs over the built client after every web build.
 *
 *   node tools/check-client.ts apps/web/dist/client/assets
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { builtAssets } from "./lib/assets.ts";
import { files } from "./lib/files.ts";

/**
 * The origins the built client names, each with why it is never contacted. EmbedPDF's fallback
 * fonts are the one network address: `fontFallback: null` never loads them. This check cannot see
 * that option turned on, so the document viewer's end-to-end test, which fails on any request to
 * another origin, and `connect-src`, which refuses one, guard it.
 */
const named: Record<string, string> = {
  "https://cdn.jsdelivr.net": "EmbedPDF's fallback font list, turned off",
  "http://www.w3.org": "XML namespaces for SVG and MathML elements",
  "http://ns.adobe.com": "XMP metadata namespaces PDFium's WebAssembly reads in a file",
  "https://react.dev": "React's error links, written into its messages",
  "https://base-ui.com": "Base UI's error links, written into its messages",
  "https://tanstack.com": "TanStack DB's error links, written into its messages",
  "https://emscripten.org": "a link in PDFium's loader's message for file URLs",
  "https://github.com": "a comment in PDFium's worker source, and cmdk's in its licence",
  "https://tailwindcss.com": "Tailwind's licence comment",
  "https://prosemirror.net":
    "a link in ProseMirror's schema error message, which the comment editor's fixed schema never raises",
  "http://localhost": "the router's placeholder origin for a page with none",
  "https://teams.microsoft.com":
    "the Teams SDK's deep links, in the Teams tab's own chunk, which the tab never builds",
  "https://res.cdn.office.net":
    "the Teams SDK's list of Teams' origins, which connect-src refuses; it falls back to the list it ships, which names the government clouds",
};

const dir = process.argv[2];
if (!dir) throw new Error("Name the built assets directory to check.");
const contracts = join(import.meta.dirname, "../packages/schemas/src/contracts");
const contractText = [...files(contracts)].flatMap((path) =>
  [...readFileSync(path, "utf8").matchAll(/description:\s*"([^"]{20,})"/g)].map((m) => m[1] ?? ""),
);
if (contractText.length < 20) throw new Error("Found too few contract descriptions to check.");

const problems: string[] = [];
const assets = readdirSync(dir).filter((name) => builtAssets.test(name));
let licensed = false;
for (const name of assets) {
  const text = readFileSync(join(dir, name), "utf8");
  if (text.includes("ZodError")) problems.push(`${name} ships zod.`);
  const quoted = contractText.find((description) => text.includes(description));
  if (quoted) problems.push(`${name} ships contract text: "${quoted}"`);
  for (const [origin] of text.matchAll(/(?:https?|wss?):\/\/[a-z0-9.-]+(?::\d+)?/gi)) {
    if (!(origin in named)) problems.push(`${name} names ${origin}.`);
  }
  // A protocol-relative address opens a string or a CSS url(): "//host.tld".
  for (const [, host] of text.matchAll(/["'`(]\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})/gi)) {
    if (!(`https://${host}` in named)) problems.push(`${name} names //${host}.`);
  }
  licensed ||=
    text.includes("Copyright (c) 2022 Paco Coursey") &&
    text.includes("The above copyright notice and this permission notice shall be included");
}
if (!licensed) problems.push("No built file carries cmdk's licence, which command-score.ts ports.");
if (problems.length) {
  console.error([...new Set(problems)].join("\n"));
  process.exit(1);
}
console.log(
  `Checked ${assets.length} built files: no zod, no contract text, no outside origin, cmdk's licence.`,
);
