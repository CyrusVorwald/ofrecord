/**
 * What the built web app ships to the browser (docs/security.md, docs/client-architecture.md), run
 * over the built client after every web build:
 *
 * - zod only in a chunk no route loads first: the browser checks a form by its write's contract
 *   (owner, 24 October), loaded once the page is idle, so zod never weighs on a first load;
 * - no contract text: the documentation the contracts write in `description`, `.meta` and
 *   `.describe` (apps/web/schema-text.ts), which the build removes as it bundles them;
 * - no address of another origin but those named below, by http, https, ws, wss, or a
 *   protocol-relative `//`, since the app contacts no outside origin;
 * - cmdk's licence, which its ported scoring must carry;
 * - and the load budget below, read from Vite's build manifest (`build.manifest`), when the build
 *   wrote one: each route's first load, any one lazy chunk, and the PDF engine, each as Brotli at
 *   the quality tools/precompress.ts serves.
 *
 *   node tools/check-client.ts apps/web/dist/client
 *
 * Every file under the directory is read, those `public/` puts beside the assets included. The
 * manifest is read and then deleted, since the server serves the directory and the manifest names
 * the paths the build read.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { documentation } from "../apps/web/schema-text.ts";
import { builtAssets, compressedSize } from "./lib/assets.ts";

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
  "https://example.com":
    'an example address in a contract\'s sentence, such as "Enter a full address, such as https://example.com/1."',
  "https://example.gov": "an example address in a contract's sentence",
  "https://hooks.example.com": "an example address in the webhook contract's sentence",
  "https://json-schema.org":
    "the JSON Schema dialect zod's schema export names, which the client never calls",
  "http://json-schema.org": "the older JSON Schema dialects zod's schema export names",
  "https://res.cdn.office.net":
    "the Teams SDK's list of Teams' origins, which connect-src refuses; it falls back to the list it ships, which names the government clouds",
};

const KiB = 1024;
/**
 * The load budget, in Brotli bytes, held at what the client weighs today so it can only fall
 * (owner, 2026-10-21), each lowered in the commit that shrinks it. The goal is Alex Russell's 2024
 * line for a JavaScript-heavy page to be interactive in 3 seconds on a budget Android phone at the
 * 75th percentile, about 365 KiB of compressed JavaScript
 * (https://infrequently.org/2024/01/performance-inequality-gap-2024/); his 5 second line is about
 * 650 KiB. Measured on 2026-10-22 (main 88820943): the heaviest first load is a page of a case,
 * 608 KiB with its stylesheets (588 KiB of it JavaScript, the editor's chunk included), and a
 * draft's is about the same; the inbox's is 539 KiB and the median route's 481 KiB. The largest
 * lazy chunk was then the editor's, 90 KiB (Base UI's since 2026-10-28, beside `lazyChunk`), and
 * the PDF engine is 1,749 KiB. Measured on 2026-10-24
 * with the manifest turned on (main 6a493a7c), which until then the build never wrote, so the
 * budget had not been checked: a page under a case loaded 659 KiB first, a draft's
 * 657 KiB and a meeting's 639 KiB. The browser's check of a form by its contract (owner, 24
 * October) loads the contracts and zod lazily, 66 KiB in all, and adds about 4 KiB to every first
 * load, the modules the contracts share with the pages splitting into chunks of their own; the
 * heaviest first load is 663 KiB with it. Rebased on 2026-10-27 onto main's 38 later commits, which
 * the lane did not touch, the same page loads 665 KiB first; main ea6602ef measured 667.3 KiB.
 * 2026-10-27, admin-members (Members' invite-members, change-role and get-member in the table
 * every first load reads, `@ofrecord/schemas/operations`): +0.8 KiB, the rebased branch on main
 * a4daf89c measured 668.1 KiB, so 669. Splitting that table out of the first load is the sweep's
 * (end-of-wave list).
 * 2026-10-27, records-lists (the list exports' two operations in that table, the toast that
 * follows a build, the selection bar's export): the rebased branch on main 37d97506e measured
 * 670 KiB rounded up, about 2 KiB over admin-members' 668.1, so 670.
 * 2026-10-27, daily-work (the reader's theme and time format applied before drawing and redrawn
 * when they change, the zones the When chooser counts in, the told delegate's notice kinds, the
 * away dialog's loading frame; the dialog and the chooser's calendar load lazily): about +6 KiB,
 * the rebased branch on main ab8145e4c measured 676 KiB rounded up, so 676.
 * 2026-10-28, inline-reveal-2 (the case page's acts and the process editor's side panel in the
 * shared layers, `InlineConfirm` deleted; after review, the editor's overlay panel and Discard
 * with Undo; after the re-check, the panel's held findings and unsent reasons): the branch on
 * main 10a74bb8c measured 676 KiB rounded up, so 676, main's own number.
 * 2026-10-28, records-lists part 2 (update-role in the operations table every first load reads,
 * the drill chip, the chip row's overflow and "+N", the measures' groups, the Filter sheet's
 * drill): about +2 KiB, the rebased branch on main 1315b6923 measured 678 KiB rounded up, so 678.
 * 2026-10-28, records-lists part 3 (get-view-reach in the operations table every first load reads,
 * the list menu's phone sheet, the selection's bulk sentence): about +2 KiB, the rebased branch
 * on main cb03536d8 measured 680 KiB rounded up, so 680.
 * 2026-10-28, records-lists part 4 (list-imports, discard-import and restore-import in the
 * operations table every first load reads, the email and phone check in the records' shared chunk,
 * and the mark on an old value that is not one): about +1 KiB over part 3's, the branch after its
 * final spot check rebased on main 6e1ba34cb measured 681 KiB rounded up, so 681.
 * 2026-10-29, eow-a (the measured height a phone's bottom bar holds focus clear by, the list's
 * loading bar, the shared filter wording, a phone's menu sheet and its history entry): about +2 KiB, the branch rebased
 * on main f2be06947 measured 683 KiB rounded up, so 683.
 * 2026-10-30, records-lists part 5 (the object routes written as literals the splitter splits, G-2,
 * against the records list's selection and bulk edit, update-records and search-records in the
 * operations table, and the combobox's phone sheet): about -8 KiB, the branch rebased on main
 * cb1d645a5, and again after the rebase onto 528eceaea, measured 675 KiB rounded up, so 675.
 * 2026-10-29, eow-b (quality web.md G-1 and G-3: every route loader's reads moved out of the
 * pages' modules into src/lib, and the process page's four tab routes written as literals the
 * splitter splits, so no page rides in the entry): the branch on main ce11612ae measured 617 KiB
 * rounded up, from 681, so 617. The operations table stays in every first load, 6.2 KiB of it:
 * apiFetch reads its method and path for every call and the session its permissions. Rebased on
 * main cb1d645a5, eow-a's 683 and eow-b's change together, measured 619 KiB rounded up, so 619.
 * 2026-10-31, eow-b rebased onto main b07bbf945, with records-lists part 5's 675 (its object routes
 * as literals, G-2) beside eow-b's loaders in src/lib: measured 604 KiB rounded up, so 604.
 * 2026-10-31, eow-full rebased onto main 496c3e7ef: main measured 604.31 KiB, a page under a case,
 * from main's own growth and the seroval 1.6.12 pin (DECISIONS.md), so 605. The route split after
 * wave 7 is the fix.
 * 2026-10-31, eow-d (final review S1, I2): about +4 KiB on the two routes that open an editor at
 * once, a draft and a case's page; rebased on eow-full's 605, measured 608 KiB rounded up, so 608.
 * Of it, about 1.7 KiB is the one owner of every layer's history entry and the shared focus return
 * (`lib/layer-history.ts`, `useLayerEntry`, `lib/layer-focus.ts`), which every route's shell
 * loads; the rest is the context menu's and the combobox's phone sheets and the caret list beside
 * an editor as a shared layer, which those two routes load at once (the eow-d review's measure).
 * 2026-11-01, eow-e (review B1, M3, M4, m5): measured just over 608 KiB on a page under a case, so 609:
 * the case's set-fact dry run as one hook a returned ask's popover shares, the reader's submission
 * line read with the case, the one send key's composition guard, and the one-time secret's close
 * guard. Loading the ask's popover lazily was tried and cost 1 KiB more in the chunk's own glue.
 * 2026-10-31, eow-f (final review SC-1, SA-3, SC-4, the row standard), rebased onto main
 * 002431401 after eow-e: the heaviest first load, a page under a case, measured 610.26 KiB, about
 * 2 KiB over eow-e's, so 611. About 1 KiB of it is each route's name while it loads
 * (`src/lib/route-titles.ts`), read in the entry so a page never loads under the last one's title;
 * the rest is in every route's shell: New case's remembered Project, Overdue's day, and the row
 * standard's shared parts.
 * 2026-11-01, ReUI comparison L2: the Decisions and Requirements routes imported `readSubjectSearch`
 * from `subject-list`, and `validateSearch` is not split, so the entry carried the whole filter
 * chunk on every route. Moved to `lib/subject-search.ts`, the heaviest first load fell to 604.
 * 2026-11-07, quality web-5b2 (R1-2): the store's lists subscribe to its changes rather than run
 * live queries, so TanStack DB's live-query engine is no longer bundled; the store's chunk fell from
 * 76.7 KB to 37.8 KB Brotli, and the heaviest first load, a page under a case, from 603 KiB
 * rounded up to 565, so 565.
 * 2026-11-07, quality web-5b2 (schemas D-5): the view keys built in `@ofrecord/schemas/view-keys`,
 * which the case list reads at once, add 312 bytes to a page under a case, 564.72 KiB to 565.02,
 * so 566.
 * 2026-11-07, quality web-7 (K-12, ui:A-4): the case list's loading state no longer draws the
 * page's header, so Insights left the entry and every first load but the case list's: on 6840ff006,
 * a page under a case fell 565.19 KiB to 551.93, the median route 449.94 to 436.68, while the case
 * list's own rose 506.35 to 509.46. The root stylesheet is now `apps/web/src/styles/app.css`, which
 * scans no test, 22.20 to 22.04 KiB. On the same build the Decisions and Requirements loaders (K-7)
 * add 0.19 KiB, to 552.12; on main 9354b4643 with web-7, seroval 1.7.2 adds 0.80, 552.06 to 552.86.
 * The operations table stays whole in every first load: `apiFetch` and `mayRun` read its methods,
 * paths, path fields and permissions, and splitting out its words awaits the owner. Measured on
 * main 37402c12e with web-7: a page under a case 565.48 to 553.14, the median 450.19 to 437.89, so
 * 554.
 * 2026-11-07, quality web-8 (the assistant's pane in every route's shell: its scroll that follows
 * the answer, its unread conversation, Share's write under a round and its pending row, the round's
 * kept key, the palette's floor, and the keys off a Mac): on main 66432ad4e a page under a case
 * rose 553.20 KiB to 554.60 and the median route 437.94 to 439.28, so 555.
 * 2026-11-08, lane f1 and quality web-8b, each measured from a clean checkout of its sha. Lane f1's
 * assistant, which follows an answer still being worked (`conversation.tsx`, `lib/assistant.ts`),
 * took a page under a case from 554.44 KiB on main 66f03be3d to 555.16 on main f3ca37f06, and the
 * median route 439.18 to 439.92, so main failed its own check. web-8b on top adds 0.17 KiB to a
 * page under a case, to 555.33 on 8fe711945, and the median to 440.03, so 556.
 * 2026-11-10, quality web-11: on main 1443b9e1a a page under a case rose 556.00 KiB to 560.31 and
 * the median route 440.73 to 442.71, so 561. On main 0c79df8f3 the same branch measured 559.86
 * and 442.33 (main 556.04 and 440.75); the schemas lane's PR 312 adds nothing to main alone,
 * but with web-11 the shared chunks both touch (`index`, `order`, `text-index`) compress about
 * 0.45 larger. Every route pays about 2.0: `lib/outbox.ts`, its own chunk of about 1.2 loaded
 * with the shell by the leave guard and the intake form's unsent words, less unsent.ts's removed
 * code, and E-17's state in the shell's combobox, layer entry and hooks. Each part of the outbox
 * is asked for by the plan's re-review: the entry in doubt sent again under its key, the growing
 * waits, `settled` with its waiters, the leave guard's count, and the two-step send at unload. A
 * page under a case pays about 2.3 more. Each module measured alone, which overstates since it
 * pays its own dictionary, the parts sum to 2.8: the writing hook's sender, its put-back and its
 * clash (about 1.0), the page view's suggestion row, clash notice and refusals (0.5), the merge
 * helpers (0.3), History and Cited by read page by page, which bring the infinite query and Show
 * more into the page's first load (0.8), and unlinked mentions as a query (0.2). The plan estimated
 * 0.6 to 1.1 in all: it priced the outbox before the re-review added its in-doubt entry, backoff
 * and waiters, and did not count the infinite query and Show more, new to this route. History
 * loaded only when opened was measured on main 0c79df8f3 and saves nothing: the route's chunk
 * falls 0.09 and Show more's 0.32 leaves, but Cited by keeps the infinite query, and the bundler
 * splits the shared chunks History would import (command-button and a sheet's 3.95, pages and
 * citations' 0.31) on every route, so a page under a case was 560.06 and the median 442.88,
 * about 0.5 more on every route; History is drawn at once.
 */
export const budget = {
  goal: 365 * KiB,
  /** Every route's first load: the entry, the route and its layouts, and their stylesheets. */
  route: 561 * KiB,
  /** Any one chunk loaded later, the PDF viewer's aside. */
  lazyChunk: 91 * KiB,
  // 2026-10-28, quality sweep ui: Base UI's chunk, the same 353,443 bytes, measured 90.02 KiB Brotli
  // after the hashed names of the chunks it imports changed, so 91.
  /** PDFium's WebAssembly and the viewer chunk, loaded only when a document opens. */
  pdfEngine: 1749 * KiB,
};

/** One file the build wrote, as Vite's manifest lists it (vite.dev/guide/backend-integration). */
interface Chunk {
  file: string;
  src?: string;
  isEntry?: boolean;
  imports?: string[];
  css?: string[];
}

/**
 * The stylesheet the root route links on every page, which the manifest keys by its absolute path,
 * or by its path from the app's root where Vite resolves it there. It imports the package's
 * stylesheet and keeps Tailwind from scanning the web's tests.
 */
const ROOT_STYLESHEET = "src/styles/app.css";
const isRootStylesheet = (key: string) =>
  key === ROOT_STYLESHEET || key.endsWith(`/apps/web/${ROOT_STYLESHEET}`);

/** A route's first load: the files it fetches before it renders. */
export interface Load {
  route: string;
  files: string[];
}

/** Every route component's first load, as TanStack Router's file routes name them. */
export function firstLoads(manifest: Record<string, Chunk>): Load[] {
  const entries = Object.keys(manifest).filter((k) => manifest[k]?.isEntry);
  if (entries.length !== 1)
    throw new Error(`The manifest names ${entries.length} entries; the budget reads one.`);
  /** A chunk, everything it imports statically, and their stylesheets. */
  const closure = (key: string, into = new Set<string>()): Set<string> => {
    const chunk = manifest[key];
    if (!chunk || into.has(chunk.file)) return into;
    into.add(chunk.file);
    for (const css of chunk.css ?? []) into.add(css);
    for (const imported of chunk.imports ?? []) closure(imported, into);
    return into;
  };
  const root = closure(entries[0] as string);
  const stylesheet = Object.entries(manifest).find(([key]) => isRootStylesheet(key));
  if (!stylesheet)
    throw new Error("The manifest names no root stylesheet; the budget would leave it out.");
  root.add(stylesheet[1].file);
  const component = (route: string) => `src/routes/${route}.tsx?tsr-split=component`;
  const routes = Object.keys(manifest).flatMap((k) => {
    const m = /^src\/routes\/(.+)\.tsx\?tsr-split=component$/.exec(k);
    return m?.[1] ? [m[1]] : [];
  });
  return routes.sort().map((route) => {
    const files = new Set(root);
    // Its layouts: each dotted prefix that is a route, unless a segment's `_` leaves it.
    const segments = route.split(".");
    for (let i = 1; i < segments.length; i++) {
      if (segments[i - 1]?.endsWith("_")) continue;
      closure(component(segments.slice(0, i).join(".")), files);
    }
    closure(component(route), files);
    return { route, files: [...files].sort() };
  });
}

/** The budget's failures for a build at `dir` described by `manifest`, with what it measured. */
export function overBudget(
  dir: string,
  manifest: Record<string, Chunk>,
  limits = budget,
): { failures: string[]; report: string } {
  const sizes = new Map<string, number>();
  const size = (file: string) => {
    if (!sizes.has(file)) sizes.set(file, compressedSize(join(dir, file)));
    return sizes.get(file) as number;
  };
  const kib = (bytes: number) => `${Math.ceil(bytes / KiB)} KiB`;
  const failures: string[] = [];
  const loads = firstLoads(manifest).map((l) => ({
    ...l,
    bytes: l.files.reduce((sum, f) => sum + size(f), 0),
  }));
  for (const l of loads)
    if (l.bytes > limits.route)
      failures.push(`${l.route} loads ${kib(l.bytes)} first, over its ${kib(limits.route)}.`);
  const entry = Object.values(manifest).find((c) => c.isEntry)?.file;
  const pdf = Object.values(manifest).filter(
    (c) => c.file.endsWith(".wasm") || c.src === "src/components/case/pdf-viewer.tsx",
  );
  const pdfBytes = pdf.reduce((sum, c) => sum + size(c.file), 0);
  if (pdf.length !== 2) failures.push("The manifest names no PDF engine and viewer chunk.");
  else if (pdfBytes > limits.pdfEngine)
    failures.push(`The PDF engine is ${kib(pdfBytes)}, over its ${kib(limits.pdfEngine)}.`);
  const lazy = Object.values(manifest)
    .map((c) => c.file)
    .filter((f) => f.endsWith(".js") && f !== entry && !pdf.some((c) => c.file === f))
    .map((f) => ({ file: f, bytes: size(f) }))
    .sort((a, b) => b.bytes - a.bytes);
  for (const c of lazy.filter((c) => c.bytes > limits.lazyChunk))
    failures.push(
      `${c.file} is ${kib(c.bytes)}, over the ${kib(limits.lazyChunk)} a chunk may be.`,
    );
  const worst = [...loads].sort((a, b) => b.bytes - a.bytes)[0];
  const report = `heaviest first load ${worst?.route} ${kib(worst?.bytes ?? 0)} (goal ${kib(limits.goal)}), largest chunk ${kib(lazy[0]?.bytes ?? 0)}, PDF engine ${kib(pdfBytes)}`;
  return { failures, report };
}

/**
 * The class `apps/web/src/classes.test.ts` plants as its probe, as Tailwind writes its selector. No
 * page may draw a bracketed value, so a built stylesheet that carries it scanned the web's tests.
 */
const TEST_PROBE = ".\\[color\\:red\\]";

/** What one built file must never carry: contract text, an origin not named, or a test's class. */
function problemsIn(name: string, text: string, contractText: string[]): string[] {
  const problems: string[] = [];
  if (name.endsWith(".css") && text.includes(TEST_PROBE))
    problems.push(`${name} draws [color:red], a class only a test names: Tailwind scanned a test.`);
  const quoted = contractText.find((description) => text.includes(description));
  if (quoted) problems.push(`${name} ships contract text: "${quoted}"`);
  for (const [origin] of text.matchAll(/(?:https?|wss?):\/\/[a-z0-9.-]+(?::\d+)?/gi)) {
    if (!(origin in named)) problems.push(`${name} names ${origin}.`);
  }
  // A protocol-relative address opens a string or a CSS url(): "//host.tld".
  for (const [, host] of text.matchAll(/["'`(]\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})/gi)) {
    if (!(`https://${host}` in named)) problems.push(`${name} names //${host}.`);
  }
  return problems;
}

/** Whether a built file carries zod: its error class's name, which every zod build holds. */
const shipsZod = (text: string) => text.includes("ZodError");

/** Every text the schemas package documents itself with, long enough to be told apart. */
function contractTexts(): string[] {
  const schemas = join(import.meta.dirname, "../packages/schemas/src");
  const texts = readdirSync(schemas, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .flatMap((f) => documentation(readFileSync(join(schemas, f), "utf8")))
    .filter((t) => t.length >= 20 && !t.includes("${") && !t.includes("\\"));
  if (texts.length < 20) throw new Error("Found too few contract descriptions to check.");
  return texts;
}

/**
 * What the built client must never carry, file by file, and the licence one file must; zod in a
 * file `firstLoaded` holds, when the manifest says which files a route loads first, or in any file
 * when it does not.
 */
function contentProblems(
  dir: string,
  paths: string[],
  firstLoaded?: ReadonlySet<string>,
): string[] {
  const contractText = contractTexts();
  const texts = paths.map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
  const problems = texts.flatMap(({ name, text }) => problemsIn(name, text, contractText));
  for (const { name, text } of texts)
    if (shipsZod(text) && (!firstLoaded || firstLoaded.has(name)))
      problems.push(
        firstLoaded ? `${name} ships zod in a route's first load.` : `${name} ships zod.`,
      );
  const licensed = texts.some(
    ({ text }) =>
      text.includes("Copyright (c) 2022 Paco Coursey") &&
      text.includes("The above copyright notice and this permission notice shall be included"),
  );
  if (!licensed)
    problems.push("No built file carries cmdk's licence, which command-score.ts ports.");
  return [...new Set(problems)];
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) throw new Error("Name the built client directory to check.");
  const manifestPath = join(dir, ".vite/manifest.json");
  const paths = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => builtAssets.test(f) && !f.startsWith(".vite"));
  let measured = "the build wrote no Vite manifest, so the load budget was not checked";
  const problems: string[] = [];
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, Chunk>;
    rmSync(join(dir, ".vite"), { recursive: true, force: true });
    const firstLoaded = new Set(firstLoads(manifest).flatMap((l) => l.files));
    problems.push(...contentProblems(dir, paths, firstLoaded));
    const { failures, report } = overBudget(dir, manifest);
    problems.push(...failures);
    measured = report;
  } else problems.push(...contentProblems(dir, paths));
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(
    `Checked ${paths.length} built files: zod in no first load, no contract text, no outside origin, cmdk's licence; ${measured}.`,
  );
}
