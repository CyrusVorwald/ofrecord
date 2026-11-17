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

  // oasdiff's own rules, unlowered: api:compat widens a snapshot's open enums before it asks, so a
  // value added to a response enum that oasdiff still sees is one added to a closed enum.
  it("takes a value added to a response enum, and one removed from a request enum, as a break", async () => {
    const answer = (values: string[]) => {
      const d = doc(["id"]);
      const schema = d.paths["/things"].get.responses["200"].content["application/json"].schema;
      Object.assign(schema.properties, { state: { type: "string", enum: values } });
      return d;
    };
    const was = write("answer-was.json", answer(["a", "b", "unknown"]));
    const grew = await breakingChanges(
      was,
      write("answer-grew.json", answer(["a", "b", "c", "unknown"])),
    );
    assert.deepEqual(
      grew.map((c) => [c.level, c.id]),
      [["error", "response-property-enum-value-added"]],
    );
    const asking = (values: string[]) => ({
      ...doc(["id"]),
      paths: {
        "/things": {
          post: {
            operationId: "make-thing",
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { kind: { type: "string", enum: values } },
                    required: ["kind"],
                  },
                },
              },
            },
            responses: { "200": { description: "ok" } },
          },
        },
      },
    });
    const narrowed = await breakingChanges(
      write("ask-was.json", asking(["a", "b"])),
      write("ask-narrowed.json", asking(["a"])),
    );
    assert.deepEqual(
      narrowed.map((c) => [c.level, c.id]),
      [["error", "request-property-enum-value-removed"]],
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
    // A checkout with no origin/main, so a rewrite names HEAD as the commit it was made from.
    for (const args of [
      ["init", "-q", "--initial-branch=main"],
      ["add", "."],
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "--no-verify",
        "-m",
        "start",
      ],
    ]) {
      const done = spawnSync("git", args, { cwd: root, encoding: "utf8" });
      assert.equal(done.status, 0, done.stderr);
    }
  });
  after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
  const snapshot = () => readFileSync(join(root, `apps/api/openapi/${V}.json`), "utf8");
  const head = () =>
    spawnSync("git", ["rev-parse", "--short=9", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).stdout.trim();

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

  // After the rewrite above, which absorbed the break.
  it("appends each rewrite to the snapshot's history, with the commit it was made from", () => {
    const again = run("--update", V, "another reason");
    assert.equal(again.status, 0, again.stderr);
    const note = (
      JSON.parse(snapshot()) as {
        info: {
          "x-ofrecord-snapshot": { reason: string; history: { reason: string; commit: string }[] };
        };
      }
    ).info["x-ofrecord-snapshot"];
    assert.equal(note.reason, "another reason");
    assert.deepEqual(
      note.history.map((h) => [h.reason, h.commit]),
      [
        ["a reason", head()],
        ["another reason", head()],
      ],
    );
  });

  // After the two above: with an origin/main behind HEAD, a rewrite names where it left main.
  it("names the commit on main a rewrite was made from, not the branch's own", () => {
    const base = head();
    for (const args of [
      ["update-ref", "refs/remotes/origin/main", "HEAD"],
      ["add", "."],
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "--no-verify",
        "-m",
        "branch",
      ],
    ]) {
      const done = spawnSync("git", args, { cwd: root, encoding: "utf8" });
      assert.equal(done.status, 0, done.stderr);
    }
    assert.notEqual(head(), base);
    const third = run("--update", V, "a third reason");
    assert.equal(third.status, 0, third.stderr);
    const history = (
      JSON.parse(snapshot()) as {
        info: { "x-ofrecord-snapshot": { history: { reason: string; commit: string }[] } };
      }
    ).info["x-ofrecord-snapshot"].history;
    assert.deepEqual(history.at(-1), {
      reason: "a third reason",
      date: history.at(-1)?.date,
      commit: base,
    });
  });
});

/** The whole check: a value added to a response enum passes when the enum is open, and fails when not. */
describe("api:compat and a response enum", () => {
  const script = resolve("tools/api-compat.ts");
  let root: string;
  const answer = (values: string[], open: boolean, since: Record<string, string> = {}) => {
    const d = doc(["id"]);
    const schema = d.paths["/things"].get.responses["200"].content["application/json"].schema;
    const state = {
      type: "string",
      enum: values,
      ...(open ? { "x-ofrecord-open-enum": true } : {}),
      ...(Object.keys(since).length ? { "x-ofrecord-enum-since": since } : {}),
    };
    Object.assign(schema.properties, { state });
    return d;
  };
  before(() => {
    root = mkdtempSync(join(tmpdir(), "ofrecord-api-compat-enum-"));
    mkdirSync(join(root, "apps/api/openapi"), { recursive: true });
  });
  after(() => rmSync(root, { recursive: true, force: true }));
  const check = (was: unknown, now: unknown) => {
    writeFileSync(join(root, `apps/api/openapi/${V}.json`), JSON.stringify(was));
    writeFileSync(join(root, "apps/api/openapi.json"), JSON.stringify(now));
    return spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
  };

  it("passes a value added to an open enum, marked with the API version it arrives in", () => {
    const grew = answer(["a", "b", "c", "unknown"], true, { c: "2027-03-31" });
    const run = check(answer(["a", "b", "unknown"], true), grew);
    assert.equal(run.status, 0, run.stderr);
  });

  it("fails a value added to a closed enum", () => {
    const run = check(answer(["a", "b"], false), answer(["a", "b", "c"], false));
    assert.equal(run.status, 1);
    assert.match(run.stderr, /response-property-enum-value-added/);
  });

  it("fails a value added to a closed enum in an error's answer too", () => {
    const failing = (values: string[]) => {
      const d = answer(values, false);
      const ok = d.paths["/things"].get.responses["200"];
      return {
        ...d,
        paths: {
          "/things": { get: { ...d.paths["/things"].get, responses: { "200": ok, "404": ok } } },
        },
      };
    };
    const run = check(failing(["a", "b"]), failing(["a", "b", "c"]));
    assert.equal(run.status, 1);
    assert.match(run.stderr, /response-property-enum-value-added/);
  });
});

/** A snapshot whose API version the document no longer serves (ADR 0015, section 5). */
describe("api:compat and a version no longer served", () => {
  const script = resolve("tools/api-compat.ts");
  const DROPPED = "2026-09-01";
  let root: string;
  before(() => {
    root = mkdtempSync(join(tmpdir(), "ofrecord-api-compat-dropped-"));
    mkdirSync(join(root, "apps/api/openapi"), { recursive: true });
    writeFileSync(join(root, `apps/api/openapi/${V}.json`), JSON.stringify(doc(["id"])));
    writeFileSync(join(root, "apps/api/openapi.json"), JSON.stringify(doc(["id"])));
  });
  after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });

  it("fails while a dropped version's snapshot is kept, and passes once it is deleted", () => {
    const dropped = join(root, `apps/api/openapi/${DROPPED}.json`);
    writeFileSync(dropped, JSON.stringify(doc(["id"])));
    const checked = run();
    assert.equal(checked.status, 1);
    assert.match(
      checked.stderr,
      new RegExp(`${DROPPED} has a snapshot but the document no longer serves it`),
    );
    rmSync(dropped);
    const passed = run();
    assert.equal(passed.status, 0, passed.stderr);
  });

  it("refuses a flag it does not know, and a flag in a value's place", () => {
    assert.equal(run("--updat", V).status, 1);
    const flagged = run("--update", V, "--allow-breaking");
    assert.equal(flagged.status, 1);
    assert.doesNotMatch(
      readFileSync(join(root, `apps/api/openapi/${V}.json`), "utf8"),
      /--allow-breaking/,
    );
  });
});
