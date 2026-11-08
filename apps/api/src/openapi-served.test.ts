import { createDb } from "@ofrecord/db";
import { databaseUrl, testPoolLimits } from "@ofrecord/db/testing";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { servedDocument } from "./openapi-served.ts";
import { loadDevProfile } from "./testing/app.ts";

/** Quality api A-1: the document was rebuilt, 2.4 MB of it, on every anonymous GET. */
describe("the served OpenAPI document", async () => {
  const profile = await loadDevProfile();
  // The file's own database, though nothing here queries, so the pool never connects.
  const { db, pool } = createDb(databaseUrl() ?? profile.databaseUrl, testPoolLimits);
  afterAll(() => pool.end());
  const { app } = createApp({ profile, db });
  const path = "/api/v1/openapi.json";

  it("answers the document with a strong ETag, and 304 to a request naming it, weak or strong", async () => {
    const first = await app.request(path);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-cache");
    expect(first.headers.get("content-type")).toMatch(/^application\/json/);
    const etag = first.headers.get("etag") ?? "";
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(await first.json()).toMatchObject({ openapi: "3.1.0" });
    for (const named of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
      const again = await app.request(path, { headers: { "if-none-match": named } });
      expect(again.status, named).toBe(304);
      expect(again.headers.get("etag")).toBe(etag);
      expect(await again.text()).toBe("");
    }
    const stale = await app.request(path, { headers: { "if-none-match": '"other"' } });
    expect(stale.status).toBe(200);
    // Compressed, the tag goes out weakened, and naming it back still answers 304.
    const compressed = await app.request(path, { headers: { "accept-encoding": "gzip" } });
    const weak = compressed.headers.get("etag") ?? "";
    expect(weak).toBe(`W/${etag}`);
    const back = await app.request(path, {
      headers: { "accept-encoding": "gzip", "if-none-match": weak },
    });
    expect(back.status).toBe(304);
  });

  // Quality schemas A-17: an answer's instant is RFC 3339 and its day `YYYY-MM-DD`, and the document
  // says so, so a generated client types each and the output parse refuses Postgres's text form.
  // Each is known by its name: `*_at` an instant, `*_on` a day, and `*_until`, `*_through`,
  // `*_since`, `as_of`, `at` and `since` one or the other (a policy is in force until a day).
  it("says every instant and day an answer carries is a date-time or a date", async () => {
    const doc = (await (await app.request(path)).json()) as Document;
    const formatsOf = (name: string): string[] => {
      if (name.endsWith("_at")) return ["date-time"];
      if (name.endsWith("_on") && name !== "waiting_on") return ["date"];
      return /_until$|_through$|_since$|^as_of$|^at$|^since$/.test(name)
        ? ["date-time", "date"]
        : [];
    };
    const untyped = [...answerProperties(doc)]
      .filter(([name, , at]) => !NOT_INSTANTS.has(`${at}.${name}`))
      .filter(([name, node]) => {
        const formats = formatsOf(name);
        return formats.length > 0 && !formats.some((f) => typed(node, doc, f));
      })
      .map(([name, , at]) => `${at}.${name}`);
    expect([...new Set(untyped)].sort()).toEqual([]);
  });

  it("builds the document once per app", async () => {
    let builds = 0;
    const served = new Hono();
    served.get(
      "/doc",
      servedDocument(() => {
        builds += 1;
        return { openapi: "3.1.0" };
      }),
    );
    expect(builds).toBe(0);
    await served.request("/doc");
    await served.request("/doc");
    expect(builds).toBe(1);
  });
});

/** The answer properties named like an instant that are not one, each with what it is. */
const NOT_INSTANTS = new Map([["MetaOutput.since", "an API version, named by its release's date"]]);

type Json = Record<string, unknown>;
type Document = { paths: Json; components: { schemas: Record<string, Json> } };
const isJson = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const REF = "#/components/schemas/";

/** The node a reference names, or the node itself. */
const followed = (node: unknown, doc: Document): unknown =>
  isJson(node) && typeof node.$ref === "string" && node.$ref.startsWith(REF)
    ? doc.components.schemas[node.$ref.slice(REF.length)]
    : node;

/** Whether a property's every non-null choice is a string of the format. */
function typed(node: unknown, doc: Document, format: string): boolean {
  const n = followed(node, doc);
  if (!isJson(n)) return false;
  const choices = Array.isArray(n.anyOf)
    ? n.anyOf.filter((c) => !(isJson(c) && c.type === "null"))
    : [n];
  return choices.length > 0 && choices.every((c) => isJson(c) && c.format === format);
}

/**
 * Every property an answer's schema holds, with the name of the operation it was met in, read
 * through references, each named shape once.
 */
function* answerProperties(doc: Document): Generator<[string, unknown, string]> {
  const seen = new Set<string>();
  function* walk(node: unknown, at: string): Generator<[string, unknown, string]> {
    if (Array.isArray(node)) for (const n of node) yield* walk(n, at);
    else if (isJson(node)) yield* within(node, at);
  }
  function* within(node: Json, at: string): Generator<[string, unknown, string]> {
    const ref = node.$ref;
    if (typeof ref === "string") {
      if (!seen.has(ref)) {
        seen.add(ref);
        yield* walk(followed(node, doc), ref.slice(REF.length));
      }
      return;
    }
    if (isJson(node.properties))
      for (const [name, value] of Object.entries(node.properties)) yield [name, value, at];
    for (const value of Object.values(node)) yield* walk(value, at);
  }
  for (const item of Object.values(doc.paths))
    for (const op of Object.values(item as Json))
      if (isJson(op) && isJson(op.responses)) yield* walk(op.responses, String(op.operationId));
}
