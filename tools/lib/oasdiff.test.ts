import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { breakingChanges, changesOf } from "./oasdiff.ts";

const V = "2026-10-11";
/** A document of one operation whose answer has these fields, every one required. */
const doc = (fields: string[]) => ({
  openapi: "3.1.0",
  info: { title: "t", version: "1", "x-ofrecord-api-versions": [{ version: V }] },
  paths: {
    "/things": {
      get: {
        operationId: "list-things",
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: Object.fromEntries(fields.map((f) => [f, { type: "string" }])),
                  required: fields,
                },
              },
            },
          },
        },
      },
    },
  },
});

describe("changesOf", () => {
  it("reads oasdiff's levels and names the operation", () => {
    assert.deepEqual(
      changesOf(
        JSON.stringify([
          { id: "a", level: 3, operationId: "decide", text: "x" },
          { id: "b", level: 2, operation: "GET", path: "/meta", text: "y" },
        ]),
      ),
      [
        { level: "error", id: "a", operation: "decide", text: "x" },
        { level: "warning", id: "b", operation: "GET /meta", text: "y" },
      ],
    );
    assert.deepEqual(changesOf(""), []);
  });
});

/** The pinned release, fetched once into the user's cache and checked each time. */
describe("oasdiff at its pinned release", () => {
  let dir: string;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "ofrecord-oasdiff-test-"));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, body: unknown) => {
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify(body));
    return file;
  };

  it("finds a removed response field an error, and an added one none", async () => {
    const base = write("base.json", doc(["id", "name"]));
    const removed = await breakingChanges(base, write("removed.json", doc(["id"])));
    assert.deepEqual(
      removed.map((c) => [c.level, c.id, c.operation]),
      [["error", "response-required-property-removed", "list-things"]],
    );
    assert.deepEqual(
      await breakingChanges(base, write("added.json", doc(["id", "name", "x"]))),
      [],
    );
  });

  it("refuses a cached archive that is not the pinned one", async () => {
    const cache = join(dir, "cache");
    mkdirSync(cache);
    for (const name of [
      "oasdiff_1.32.1_darwin_all.tar.gz",
      "oasdiff_1.32.1_linux_amd64.tar.gz",
      "oasdiff_1.32.1_linux_arm64.tar.gz",
    ])
      writeFileSync(join(cache, name), "not oasdiff");
    const base = write("same.json", doc(["id"]));
    await assert.rejects(breakingChanges(base, base, cache), /not the archive pinned/);
  });
});

/** `--update` writes a snapshot only when nothing breaks, or a reason says why a break may stand. */
describe("api:compat --update", () => {
  const script = resolve("tools/api-compat.ts");
  let root: string;
  before(() => {
    root = mkdtempSync(join(tmpdir(), "ofrecord-api-compat-test-"));
    mkdirSync(join(root, "apps/api/openapi"), { recursive: true });
    writeFileSync(join(root, `apps/api/openapi/${V}.json`), JSON.stringify(doc(["id", "name"])));
    writeFileSync(join(root, "apps/api/openapi.json"), JSON.stringify(doc(["id"])));
  });
  after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
  const snapshot = () => readFileSync(join(root, `apps/api/openapi/${V}.json`), "utf8");

  it("fails the check on a break", () => {
    const checked = run();
    assert.equal(checked.status, 1);
    assert.match(checked.stderr, /response-required-property-removed/);
  });

  it("refuses to absorb a break without --allow-breaking, and writes nothing", () => {
    const before = snapshot();
    const refused = run("--update", V, "a reason");
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /--allow-breaking/);
    assert.equal(snapshot(), before);
  });

  it("absorbs it with a reason, kept in the snapshot", () => {
    const allowed = run("--update", V, "a reason", "--allow-breaking", "not released yet");
    assert.equal(allowed.status, 0, allowed.stderr);
    const written = JSON.parse(snapshot()) as {
      info: { "x-ofrecord-snapshot": { allowed_breaking: { reason: string; changes: string[] } } };
    };
    assert.deepEqual(written.info["x-ofrecord-snapshot"].allowed_breaking, {
      reason: "not released yet",
      changes: ["response-required-property-removed"],
    });
    assert.equal(run().status, 0);
  });
});
