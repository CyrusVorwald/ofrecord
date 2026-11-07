import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { firstLoads, overBudget } from "./check-client.ts";

const SCRIPT = join(import.meta.dirname, "check-client.ts");
const LICENCE =
  "/* Copyright (c) 2022 Paco Coursey. The above copyright notice and this permission notice shall be included */";
const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A built client of `files`; its directory. */
function build(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "ofrecord-client-"));
  dirs.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
const check = (dir: string) => {
  const run = spawnSync("node", [SCRIPT, dir], { encoding: "utf8" });
  return { status: run.status, out: run.stdout + run.stderr };
};

describe("check-client's contents", () => {
  const description =
    /description:\s*"([^"]{20,})"/.exec(
      readFileSync(join(import.meta.dirname, "../packages/schemas/src/contracts/cases.ts"), "utf8"),
    )?.[1] ?? "";

  it("refuses zod, contract text, outside origins, and a build without cmdk's licence", () => {
    assert.ok(description, "a contract description to plant");
    const { status, out } = check(
      build({
        "assets/zz.js": `ZodError;"${description}";"https://evil.example";"//evil.example.com";`,
        // A file public/ puts beside the assets is read too.
        "worklet.js": '"https://elsewhere.example"',
      }),
    );
    assert.equal(status, 1);
    for (const line of [
      // With no manifest to say which files a route loads first, zod is refused in any.
      "assets/zz.js ships zod.",
      `assets/zz.js ships contract text: "${description}"`,
      "assets/zz.js names https://evil.example.",
      "assets/zz.js names //evil.example.com.",
      "worklet.js names https://elsewhere.example.",
      "No built file carries cmdk's licence, which command-score.ts ports.",
    ])
      assert.ok(out.includes(line), `${line}\n${out}`);
  });

  it("finds the documentation of the schemas package's leaf schemas too", () => {
    const leaf = /description:\s*"([^"]{20,})"/.exec(
      readFileSync(join(import.meta.dirname, "../packages/schemas/src/drafts.ts"), "utf8"),
    )?.[1];
    assert.ok(leaf, "a schema's description to plant");
    const { status, out } = check(build({ "assets/zz.js": `${LICENCE}"${leaf}";` }));
    assert.equal(status, 1);
    assert.ok(out.includes(`assets/zz.js ships contract text: "${leaf}"`), out);
  });

  it("refuses zod in a route's first load and allows it in a chunk loaded later", () => {
    const manifest = {
      "client.tsx": { file: "assets/entry.js", isEntry: true },
      "src/routes/_app.tsx?tsr-split=component": { file: "assets/app.js" },
      "contracts.ts": { file: "assets/contracts.js" },
      "/repo/apps/web/src/styles/app.css": { file: "assets/app.css" },
      "pdfium.wasm": { file: "assets/pdfium.wasm" },
      "src/components/case/pdf-viewer.tsx": {
        file: "assets/pdf.js",
        src: "src/components/case/pdf-viewer.tsx",
      },
    };
    const files = (app: string) => ({
      ".vite/manifest.json": JSON.stringify(manifest),
      "assets/entry.js": LICENCE,
      "assets/app.js": app,
      "assets/contracts.js": "ZodError",
      "assets/app.css": "p{}",
      "assets/pdfium.wasm": "w",
      "assets/pdf.js": "p",
    });
    const lazy = check(build(files("a")));
    assert.equal(lazy.status, 0, lazy.out);
    const first = check(build(files("ZodError")));
    assert.equal(first.status, 1);
    assert.ok(first.out.includes("assets/app.js ships zod in a route's first load."), first.out);
  });

  it("refuses a built stylesheet that carries a class only a test names", () => {
    // Tailwind escapes the class in its selector, so the check reads the built form.
    const { status, out } = check(
      build({ "assets/zz.js": LICENCE, "assets/app.css": ".\\[color\\:red\\]{color:red}" }),
    );
    assert.equal(status, 1);
    assert.ok(out.includes("assets/app.css draws [color:red], a class only a test names"), out);
    // The class is the probe apps/web/src/classes.test.ts plants, which no page may draw.
    const probe = readFileSync(
      join(import.meta.dirname, "../apps/web/src/classes.test.ts"),
      "utf8",
    );
    assert.ok(probe.includes("[color:red]"), "classes.test.ts still plants [color:red]");
  });

  it("is run by the web's build over the directory precompress compresses, so each file it reads is served compressed", () => {
    const build = JSON.parse(
      readFileSync(join(import.meta.dirname, "../apps/web/package.json"), "utf8"),
    ).scripts.build as string;
    const dirOf = (script: string) =>
      new RegExp(`tools/${script}\\.ts (\\S+)`).exec(build)?.[1] ?? `no ${script} step`;
    assert.equal(dirOf("precompress"), dirOf("check-client"));
  });

  it("passes a clean build, and says when no manifest let it check the budget", () => {
    const { status, out } = check(build({ "assets/zz.js": `${LICENCE}"https://react.dev";` }));
    assert.equal(status, 0, out);
    assert.match(out, /no Vite manifest, so the load budget was not checked/);
  });

  it("reads the manifest and deletes it, since the server serves the directory", () => {
    const manifest = {
      "client.tsx": { file: "assets/entry.js", isEntry: true },
      "src/routes/_app.tsx?tsr-split=component": { file: "assets/app.js" },
      "/repo/apps/web/src/styles/app.css": { file: "assets/app.css" },
      "pdfium.wasm": { file: "assets/pdfium.wasm" },
      "src/components/case/pdf-viewer.tsx": {
        file: "assets/pdf.js",
        src: "src/components/case/pdf-viewer.tsx",
      },
    };
    const dir = build({
      ".vite/manifest.json": JSON.stringify(manifest),
      "assets/entry.js": LICENCE,
      "assets/app.js": "a",
      "assets/app.css": "p{}",
      "assets/pdfium.wasm": "w",
      "assets/pdf.js": "p",
    });
    const { status, out } = check(dir);
    assert.equal(status, 0, out);
    assert.match(out, /heaviest first load _app/);
    assert.equal(existsSync(join(dir, ".vite")), false);
  });
});

describe("check-client's load budget", () => {
  /** Vite's manifest for an entry, a layout, two routes under it, one escaping a parent, and the PDF engine. */
  const manifest = {
    "node_modules/start/client.tsx": {
      file: "assets/entry.js",
      isEntry: true,
      imports: ["_shared.js"],
    },
    "_shared.js": { file: "assets/shared.js" },
    "/repo/apps/web/src/styles/app.css": { file: "assets/globals.css" },
    "src/routes/_app.tsx?tsr-split=component": { file: "assets/app.js", imports: ["_shell.js"] },
    "_shell.js": { file: "assets/shell.js", css: ["assets/shell.css"] },
    "src/routes/_app.cases.$caseId.tsx?tsr-split=component": {
      file: "assets/case.js",
      imports: ["_editor.js"],
    },
    "src/routes/_app.cases.$caseId_.pages.$pageId.tsx?tsr-split=component": {
      file: "assets/page.js",
    },
    "_editor.js": { file: "assets/editor.js" },
    "src/components/case/pdf-viewer.tsx": {
      file: "assets/pdf.js",
      src: "src/components/case/pdf-viewer.tsx",
    },
    "node_modules/pdfium/pdfium.wasm": { file: "assets/pdfium.wasm" },
    "_lazy.js": { file: "assets/lazy.js" },
  };

  it("loads the entry, the global stylesheet, each layout, and the route's own imports", () => {
    const loads = Object.fromEntries(firstLoads(manifest).map((l) => [l.route, l.files]));
    const root = ["assets/entry.js", "assets/globals.css", "assets/shared.js"];
    const app = ["assets/app.js", "assets/shell.css", "assets/shell.js"];
    assert.deepEqual(loads._app, [...root, ...app].sort());
    assert.deepEqual(
      loads["_app.cases.$caseId"],
      [...root, ...app, "assets/case.js", "assets/editor.js"].sort(),
    );
    // `$caseId_` leaves the case's layout: the page does not load the case's chunks.
    assert.deepEqual(
      loads["_app.cases.$caseId_.pages.$pageId"],
      [...root, ...app, "assets/page.js"].sort(),
    );
  });

  it("finds the root stylesheet by the web's own entry stylesheet, and refuses a manifest that names none", () => {
    const { "/repo/apps/web/src/styles/app.css": _, ...rest } = manifest;
    // The package's stylesheet is not the web's root one: the web imports it into its own.
    const named = {
      ...rest,
      "/repo/packages/ui/src/styles/globals.css": { file: "assets/ui.css" },
    };
    // Vite keys a file inside the app's root by its relative path, so either key is the stylesheet.
    const relative = { ...rest, "src/styles/app.css": { file: "assets/globals.css" } };
    assert.ok(firstLoads(relative).every((l) => l.files.includes("assets/globals.css")));
    assert.throws(
      () => firstLoads(named),
      /^Error: The manifest names no root stylesheet; the budget would leave it out\.$/,
    );
  });

  it("fails a route, a chunk, and the PDF engine over their limits, and passes them under", () => {
    // Random bytes, which Brotli cannot shrink, so each file weighs about its length.
    const bytes = (n: number) =>
      Buffer.from(Array.from({ length: n }, () => Math.floor(Math.random() * 256)));
    const dir = build({});
    for (const chunk of Object.values(manifest)) {
      const n =
        chunk.file === "assets/editor.js" ? 3000 : chunk.file === "assets/pdfium.wasm" ? 6000 : 100;
      mkdirSync(dirname(join(dir, chunk.file)), { recursive: true });
      writeFileSync(join(dir, chunk.file), bytes(n));
    }
    writeFileSync(join(dir, "assets/shell.css"), bytes(100));
    const loose = { goal: 0, route: 10_000, lazyChunk: 4000, pdfEngine: 7000 };
    assert.deepEqual(overBudget(dir, manifest, loose).failures, []);
    const tight = { goal: 0, route: 3000, lazyChunk: 2000, pdfEngine: 4000 };
    const { failures } = overBudget(dir, manifest, tight);
    assert.equal(failures.length, 3, failures.join("\n"));
    assert.match(failures[0] ?? "", /^_app\.cases\.\$caseId loads 4 KiB first, over its 3 KiB\.$/);
    assert.match(failures[1] ?? "", /^The PDF engine is 6 KiB, over its 4 KiB\.$/);
    assert.match(
      failures[2] ?? "",
      /^assets\/editor\.js is 3 KiB, over the 2 KiB a chunk may be\.$/,
    );
  });
});
