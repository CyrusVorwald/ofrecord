import { createDb } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { databaseUrl, testPoolLimits } from "@ofrecord/db/testing";
import { PortError } from "@ofrecord/ports";
import { pathFields } from "@ofrecord/schemas";
import { OWN_VERSION, refusedForApps, ServiceError } from "@ofrecord/service";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { apiErrorOf, errorResponse } from "./caller.ts";
import { loadProfile } from "./profile.ts";
import { honoPath } from "./router.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/** Every entry appears in the router and the document, and no route exists outside the registry (docs/api-surface.md). */
/** The query a write's route documents: `dry_run` where the operation takes one (api-surface.md, Dry runs). */
const dryRunQuery = (op: { kind: string; dryRun?: true }) =>
  op.kind === "command" || op.dryRun ? ["dry_run"] : [];

describe("registry binding", async () => {
  const profile = await loadProfile({ name: "dev", env: {} });
  // The file's own database, though nothing here queries, so the pool never connects.
  const { db, pool } = createDb(databaseUrl() ?? profile.databaseUrl, testPoolLimits);
  afterAll(() => pool.end());
  const { app, service } = createApp({ profile, db });
  const operations = service.registry.definitions();
  const routes = app.routes
    .filter((r) => r.method !== "ALL" && r.path.startsWith("/api/"))
    .map((r) => `${r.method} ${r.path}`);
  type Documented = {
    operationId?: string;
    tags?: string[];
    parameters?: { name: string; in: string; schema?: { type?: string } }[];
    requestBody?: unknown;
    responses: Record<
      string,
      {
        headers?: Record<string, unknown>;
        content?: { "application/json"?: { schema?: { $ref?: string } } };
      }
    >;
    security?: unknown[];
    "x-ofrecord-tier"?: number;
    "x-ofrecord-since"?: string;
    "x-ofrecord-tier-by-requirement-kind"?: boolean;
    "x-ofrecord-confirmation"?: string;
  };
  const document = (await (await app.request("/api/v1/openapi.json")).json()) as {
    paths: Record<string, Record<string, Documented>>;
    components: {
      securitySchemes?: Record<string, unknown>;
      schemas: Record<string, { properties?: Record<string, { $ref?: string }> }>;
    };
  };
  const documented = Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => ({ path, method, id: op.operationId, op })),
  );

  it("binds every operation to exactly one route", () => {
    for (const op of operations) {
      const route = `${op.method} ${honoPath(op.path)}`;
      expect(
        routes.filter((r) => r === route),
        route,
      ).toHaveLength(1);
    }
  });

  it("has no route outside the registry, other than the document, the event stream, and the assistant's followed turns", () => {
    const expected = new Set([
      ...operations.map((op) => `${op.method} ${honoPath(op.path)}`),
      "GET /api/v1/openapi.json",
      "GET /api/v1/events/stream",
      // `ask-assistant` followed as server-sent events; the operation itself is the registry's.
      "POST /api/v1/conversations/ask/stream",
      // Coming back to a followed turn after a dropped connection, and stopping one on purpose.
      "GET /api/v1/conversations/turns/:turnId/stream",
      "POST /api/v1/conversations/turns/:turnId/stop",
      // `draft-case-brief` followed the same way (wave 6, slice E).
      "POST /api/v1/projects/:project_id/cases/:case_id/briefs/stream",
    ]);
    expect([...new Set(routes)].sort()).toEqual([...expected].sort());
  });

  // Quality api A-2: an App calls /api with its Installation's bearer token (ADR 0014, section 1).
  it("names the session and an App's token, each operation an App may call a scope of the token", () => {
    const schemes = document.components.securitySchemes ?? {};
    expect(Object.keys(schemes).sort()).toEqual(["app", "session"]);
    const app = schemes.app as {
      type: string;
      flows: { clientCredentials: { tokenUrl: string; scopes: Record<string, string> } };
    };
    expect(app.type).toBe("oauth2");
    expect(app.flows.clientCredentials.tokenUrl).toBe("/oauth/token");
    const forApps = operations.filter((op) => refusedForApps(op) === null).map((op) => op.name);
    expect(forApps.length).toBeGreaterThan(0);
    // Any App's token submits its own next version, granted or not (service apps/gate.ts).
    const scoped = forApps.filter((name) => name !== OWN_VERSION);
    expect(Object.keys(app.flows.clientCredentials.scopes).sort()).toEqual(scoped.sort());
    const tokenFor = (name: string) => (name === OWN_VERSION ? [] : [name]);
    for (const op of operations) {
      const entry = documented.find((d) => d.id === op.name)?.op;
      const signedIn = [
        { session: [] },
        ...(refusedForApps(op) === null ? [{ app: tokenFor(op.name) }] : []),
      ];
      // get-meta answers before sign-in too (docs/security.md).
      expect(entry?.security, op.name).toEqual(op.anonymous ? [{}, ...signedIn] : signedIn);
    }
  });

  // Quality api A-7: the service holds a person to three turns being worked at once.
  it("documents the turn limit's 409 on the operations that run a turn, and no other", () => {
    for (const { id, op } of documented) {
      const conflict = JSON.stringify(op.responses["409"] ?? null);
      expect(conflict.includes("three answers are already being worked"), id).toBe(
        id === "ask-assistant" || id === "draft-case-brief",
      );
    }
  });

  it("documents every operation once, by its name, under its group", () => {
    expect(documented.map((d) => d.id).sort()).toEqual(operations.map((o) => o.name).sort());
    for (const op of operations) {
      const entry = documented.find((d) => d.id === op.name);
      expect(entry?.path).toBe(`/api/v1${op.path}`);
      expect(entry?.method).toBe(op.method.toLowerCase());
    }
  });

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  it("places every field where the router reads it, and documents the status, headers, and tier", () => {
    for (const op of operations) {
      const entry = documented.find((d) => d.id === op.name)?.op as Documented;
      const inPath = (entry.parameters ?? []).filter((p) => p.in === "path").map((p) => p.name);
      expect(inPath.sort(), op.name).toEqual([...pathFields(op.path)].sort());
      const inQuery = (entry.parameters ?? []).filter((p) => p.in === "query");
      if (op.method === "GET") {
        expect(entry.requestBody, op.name).toBeUndefined();
        for (const q of inQuery) expect(q.schema?.type, `${op.name} ${q.name}`).not.toBe("object");
      } else {
        expect(
          inQuery.map((q) => q.name),
          op.name,
        ).toEqual(dryRunQuery(op));
      }
      const success = entry.responses[String(op.status ?? 200)];
      expect(success, `${op.name} answers ${op.status ?? 200}`).toBeTruthy();
      expect(Object.keys(success?.headers ?? {})).toEqual([
        "X-Request-Id",
        "OfRecord-Api-Version",
        "OfRecord-Release",
        "Idempotent-Replayed",
      ]);
      // Every operation can be asked for an API version this deployment no longer serves.
      for (const status of ["400", "401", "404", "410"]) {
        expect(entry.responses[status], `${op.name} ${status}`).toBeTruthy();
      }
      // A read answers no conflict and refuses only what it declares; every write can meet both.
      expect(Boolean(entry.responses["409"]), `${op.name} 409`).toBe(op.kind !== "read");
      expect(Boolean(entry.responses["422"]), `${op.name} 422`).toBe(
        op.kind !== "read" || Boolean(op.errors?.length),
      );
      expect(Boolean(entry.responses["503"]), `${op.name} 503`).toBe(op.unavailable === true);
      expect(Boolean(entry.responses["415"]), `${op.name} 415`).toBe(op.method !== "GET");
      expect(entry["x-ofrecord-confirmation"], op.name).toBe(op.confirmation);
      expect(entry["x-ofrecord-tier"]).toBe(op.tier);
      expect(entry["x-ofrecord-since"]).toBe(op.since ?? "2026-10-11");
      expect(entry["x-ofrecord-tier-by-requirement-kind"]).toBe(
        op.tierByRequirementKind ? true : undefined,
      );
    }
  });

  const bodyOf = (name: string, status: string) =>
    documented.find((d) => d.id === name)?.op.responses[status]?.content?.["application/json"]
      ?.schema?.$ref;

  it("refuses an unsigned get-meta a query field it does not take, as a signed-in one is (A-9)", async () => {
    const response = await app.request("/api/v1/meta?x=1");
    expect(response.status).toBe(400);
    const body = (await response.json()) as { issues?: { path: (string | number)[] }[] };
    expect(body.issues?.map((i) => i.path)).toEqual([["x"]]);
    // With nothing extra it still answers anyone.
    expect((await app.request("/api/v1/meta")).status).toBe(200);
  });

  it("promises a read only the errors a read can answer", () => {
    const view = documented.find((d) => d.id === "get-view")?.op as Documented;
    // 431 is the server's own, to a request line and headers over its limit, whatever the operation.
    expect(Object.keys(view.responses).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "410",
      "431",
    ]);
    const whoami = documented.find((d) => d.id === "whoami")?.op as Documented;
    expect(whoami.responses["403"]).toBeUndefined();
  });

  it("gives a command that names the Case's version a 409 with the Case as it now stands", () => {
    expect(bodyOf("decide", "409")).toBe("#/components/schemas/ConflictError");
    expect(document.components.schemas.ConflictError?.properties?.current?.$ref).toBe(
      "#/components/schemas/CaseDetail",
    );
    expect(bodyOf("decide", "422")).toBe("#/components/schemas/RefusedError");
    // A write names no Case version and declares no refusal: its 409 names a taken slug in
    // `issues`, and its 422 carries no refusal.
    expect(bodyOf("create-view", "409")).toBe("#/components/schemas/InvalidError");
    expect(bodyOf("create-view", "422")).toBe("#/components/schemas/Error");
  });

  it("adds a later API version's field set as an alternative of its own, the earlier ones as they were", () => {
    const saved = documented.find((d) => d.id === "save-unsent-text");
    const body = (
      saved?.op.requestBody as
        | { content: { "application/json": { schema: { oneOf: unknown[] } } } }
        | undefined
    )?.content["application/json"].schema.oneOf;
    // Each later alternative excludes every other subject of its own version (wave 7: process,
    // form, policy, and object, review S4).
    const later = ["process_id", "form_id", "policy_id", "object_id"];
    const others = (key: string) =>
      ["case_id", "record_id", ...later].filter((k) => k !== key).map((k) => ({ required: [k] }));
    expect(body).toEqual([
      { required: ["case_id"], not: { anyOf: [{ required: ["record_id"] }] } },
      { required: ["record_id"], not: { anyOf: [{ required: ["case_id"] }] } },
      ...later.map((key) => ({ required: [key], not: { anyOf: others(key) } })),
    ]);
  });

  it("carries each operation's confirmation text, which a tier 2 client shows", () => {
    const create = operations.find((o) => o.name === "create-view");
    expect(create?.confirmation).toBeTruthy();
    expect(documented.find((d) => d.id === "create-view")?.op["x-ofrecord-confirmation"]).toBe(
      create?.confirmation,
    );
  });
});

describe("an error response", () => {
  it("carries beside `error` only the fields the error body defines", async () => {
    const app = new Hono().get("/", (c) =>
      errorResponse(
        c,
        apiErrorOf(
          new ServiceError("conflict", "x", {
            cause: "Key (slug)=(a) already exists",
            link_rejection: "used",
            issues: [],
          }),
        ),
      ),
    );
    const body = (await (await app.request("/")).json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["error", "issues"]);
  });
});

type Failure = { error: { code: string; message: string }; issues?: { path: unknown[] }[] };

/** Operations through the routes as a browser calls them, on the test database. */
describe.skipIf(!hasDatabase())("registry routes", () => {
  let t: TestApp;
  let projectId: string;
  beforeAll(async () => {
    t = await testApp();
    projectId = (await t.harness.installPurchaseRequest()).projectId;
  });
  afterAll(async () => {
    await t?.close();
  });

  const definition = {
    filter: {
      and: [
        { field: "state", op: "any_of", value: ["active"] },
        { field: "waiting_on", op: "any_of", value: ["me"] },
      ],
    },
    sort: "updated",
    direction: "desc",
    group: "process",
    columns: ["number", "title", "due"],
  };
  /** As a View stores it: a column no list shows dropped. */
  const stored = { ...definition, columns: ["number", "due"] };

  it("judges an email value by the API version the request was made at (records-lists R2-N1)", async () => {
    const create = async (version?: string) =>
      t.app.request("/api/v1/records", {
        method: "POST",
        headers: {
          ...(await t.headersFor("admin")),
          ...(version ? { "OfRecord-Api-Version": version } : {}),
        },
        body: JSON.stringify({
          object_id: t.harness.organization.partyObjectId,
          values: { name: `Pinned ${version ?? "now"}`, email: ["not an address"] },
        }),
      });
    // Pinned and current at once, so one request's version never reaches another.
    const answers = await Promise.all([
      create("2026-10-11"),
      create(),
      create("2026-10-11"),
      create(),
    ]);
    expect(answers.map((r) => r.status)).toEqual([201, 400, 201, 400]);
  });

  it("documents each status a document source's failures answer", async () => {
    const document = (await (await t.app.request("/api/v1/openapi.json")).json()) as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    const source = t.profile.ports.documentSources.local;
    if (!source) throw new Error("The dev profile has no local document source.");
    const created = await t.app.request("/api/v1/documents", {
      method: "POST",
      headers: await t.headersFor("admin"),
      body: JSON.stringify({ project_id: projectId, document_type_slug: "quote", name: "Sourced" }),
    });
    const documentId = ((await created.json()) as { id: string }).id;
    const calls = [
      {
        path: "/document-sources/{provider}/items",
        method: "get",
        port: "list" as const,
        call: async () =>
          t.app.request("/api/v1/document-sources/local/items", {
            headers: await t.headersFor("admin"),
          }),
      },
      {
        path: "/documents/{document_id}/versions/import",
        method: "post",
        port: "fetch" as const,
        call: async () =>
          t.app.request(`/api/v1/documents/${documentId}/versions/import`, {
            method: "POST",
            headers: await t.headersFor("admin"),
            body: JSON.stringify({ provider: "local", item_id: "quote.txt", version: "v1" }),
          }),
      },
    ];
    for (const { path, method, port, call } of calls) {
      for (const [code, status] of [
        ["not_found", 422],
        ["version_changed", 422],
        ["provider_error", 503],
      ] as const) {
        vi.spyOn(source, port).mockRejectedValueOnce(new PortError(code, "The source failed."));
        const response = await call();
        expect(response.status, `${path} ${code}`).toBe(status);
        expect(
          document.paths[`/api/v1${path}`]?.[method]?.responses[String(status)],
          `${path} documents ${status}`,
        ).toBeTruthy();
      }
    }
  });

  it("saves, lists, reads, changes, and deletes a View, each by its own route", async () => {
    const views = `/api/v1/projects/${projectId}/views`;
    const created = await t.app.request(views, {
      method: "POST",
      headers: await t.headersFor("requester"),
      body: JSON.stringify({ name: "Mine", definition }),
    });
    expect(created.status).toBe(201);
    const view = (await created.json()) as { id: string; name: string; is_shared: boolean };
    expect(view).toMatchObject({ name: "Mine", is_shared: false });

    const listed = await t.app.request(views, { headers: await t.headersFor("requester") });
    expect(listed.status).toBe(200);
    const page = (await listed.json()) as { items: { id: string }[] };
    expect(page.items.map((v) => v.id)).toContain(view.id);
    // Private to its owner: another Member of the Project does not see it.
    const other = (await (
      await t.app.request(views, { headers: await t.headersFor("reviewer") })
    ).json()) as { items: { id: string }[] };
    expect(other.items.map((v) => v.id)).not.toContain(view.id);

    const read = await t.app.request(`${views}/${view.id}`, {
      headers: await t.headersFor("requester"),
    });
    expect(read.status).toBe(200);
    expect(((await read.json()) as { definition: unknown }).definition).toEqual(stored);

    // The path names the View; a different id in the body is refused, never silently overruled.
    const clashing = await t.app.request(`${views}/${view.id}`, {
      method: "PATCH",
      headers: await t.headersFor("requester"),
      body: JSON.stringify({ view_id: uuidv7(), name: "Shared", is_shared: true }),
    });
    expect(clashing.status).toBe(400);
    expect(((await clashing.json()) as { issues: { path: string[] }[] }).issues).toMatchObject([
      { path: ["view_id"], code: "invalid_value" },
    ]);
    const changed = await t.app.request(`${views}/${view.id}`, {
      method: "PATCH",
      headers: await t.headersFor("requester"),
      body: JSON.stringify({ view_id: view.id, name: "Shared", is_shared: true }),
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ id: view.id, name: "Shared", is_shared: true });

    const deleted = await t.app.request(`${views}/${view.id}`, {
      method: "DELETE",
      headers: await t.headersFor("requester"),
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({ id: view.id, deleted: true });
    const gone = await t.app.request(`${views}/${view.id}`, {
      headers: await t.headersFor("requester"),
    });
    expect(gone.status).toBe(404);
  });

  it("answers a soft create sent again with its Idempotency-Key with the first answer", async () => {
    const views = `/api/v1/projects/${projectId}/views`;
    const send = async (k = `retry-${uuidv7()}`) =>
      t.app.request(views, {
        method: "POST",
        headers: await t.headersFor("requester", { "Idempotency-Key": k }),
        body: JSON.stringify({ name: "Retried", definition }),
      });
    const key = `retry-${uuidv7()}`;
    const first = await send(key);
    expect(first.status).toBe(201);
    expect(first.headers.get("Idempotent-Replayed")).toBeNull();
    const created = (await first.json()) as { id: string };
    const again = await send(key);
    expect(again.status).toBe(201);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(((await again.json()) as { id: string }).id).toBe(created.id);
    // A new key is a new request.
    const other = await send();
    expect(((await other.json()) as { id: string }).id).not.toBe(created.id);
    const listed = (await (
      await t.app.request(views, { headers: await t.headersFor("requester") })
    ).json()) as { items: { id: string }[] };
    expect(listed.items.filter((v) => v.id === created.id)).toHaveLength(1);
  });

  it("lists the Organization's actors, or those with the ids given as a repeated key", async () => {
    const { people } = t.harness;
    const all = await t.app.request("/api/v1/actors?limit=50", {
      headers: await t.headersFor("requester"),
    });
    expect(all.status).toBe(200);
    const names = ((await all.json()) as { items: { display_name: string }[] }).items.map(
      (a) => a.display_name,
    );
    expect(names).toEqual(expect.arrayContaining(["Avery Admin", "Riley Requester"]));
    const some = await t.app.request(
      `/api/v1/actors?ids=${people.admin.id}&ids=${people.approver.id}`,
      { headers: await t.headersFor("requester") },
    );
    expect(some.status).toBe(200);
    const items = ((await some.json()) as { items: { id: string; kind: string }[] }).items;
    expect(items.map((a) => a.id).sort()).toEqual([people.admin.id, people.approver.id].sort());
    expect(items.every((a) => a.kind === "member")).toBe(true);
  });

  it("refuses a malformed row id as invalid, naming the field, before the operation runs", async () => {
    const headers = await t.headersFor("requester");
    const inPath = await t.app.request(`/api/v1/projects/not-an-id/cases`, { headers });
    expect(inPath.status).toBe(400);
    const pathFailure = (await inPath.json()) as Failure;
    expect(pathFailure.error.code).toBe("invalid");
    expect(pathFailure.issues?.map((i) => i.path)).toEqual([["project_id"]]);

    const inBody = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers,
      body: JSON.stringify({ process_id: "12345" }),
    });
    expect(inBody.status).toBe(400);
    const bodyFailure = (await inBody.json()) as Failure;
    expect(bodyFailure.issues?.map((i) => i.path)).toContainEqual(["process_id"]);

    // A body that is not a JSON object is refused the same way.
    for (const body of ["[]", "null"]) {
      const notObject = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
        method: "POST",
        headers,
        body,
      });
      expect(notObject.status, body).toBe(400);
      expect(((await notObject.json()) as Failure).error.code, body).toBe("invalid");
    }

    const inQuery = await t.app.request("/api/v1/actors?ids=nope", { headers });
    expect(inQuery.status).toBe(400);
    expect(((await inQuery.json()) as Failure).issues?.map((i) => i.path)).toEqual([["ids", 0]]);
  });
});
