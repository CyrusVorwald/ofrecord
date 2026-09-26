import { createDb } from "@ofrecord/db";
import { pathFields } from "@ofrecord/schemas";
import { listOperations } from "@ofrecord/service";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";
import { honoPath } from "./router.ts";

/** Every entry appears in the router and the document, and no route exists outside the registry (docs/api-surface.md). */
describe("registry binding", async () => {
  const profile = await loadProfile({ name: "dev", env: {} });
  const { app } = createApp({ profile, db: createDb(profile.databaseUrl).db });
  const operations = listOperations();
  const routes = app.routes
    .filter((r) => r.method !== "ALL" && r.path.startsWith("/api/"))
    .map((r) => `${r.method} ${r.path}`);
  type Documented = {
    operationId?: string;
    tags?: string[];
    parameters?: { name: string; in: string; schema?: { type?: string } }[];
    requestBody?: unknown;
    responses: Record<string, { headers?: Record<string, unknown> }>;
    security?: unknown[];
    "x-ofrecord-tier"?: number;
    "x-ofrecord-tier-by-requirement-kind"?: boolean;
  };
  const document = (await (await app.request("/api/v1/openapi.json")).json()) as {
    paths: Record<string, Record<string, Documented>>;
    components: { securitySchemes?: Record<string, unknown> };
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

  it("has no route outside the registry, other than the document and the event stream", () => {
    const expected = new Set([
      ...operations.map((op) => `${op.method} ${honoPath(op.path)}`),
      "GET /api/v1/openapi.json",
      "GET /api/v1/events/stream",
    ]);
    expect([...new Set(routes)].sort()).toEqual([...expected].sort());
  });

  it("documents every operation once, by its name, under its group", () => {
    expect(documented.map((d) => d.id).sort()).toEqual(operations.map((o) => o.name).sort());
    for (const op of operations) {
      const entry = documented.find((d) => d.id === op.name);
      expect(entry?.path).toBe(`/api/v1${op.path}`);
      expect(entry?.method).toBe(op.method.toLowerCase());
    }
  });

  it("places every field where the router reads it, and documents the status, headers, and tier", () => {
    expect(Object.keys(document.components.securitySchemes ?? {})).toEqual(["session"]);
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
        ).toEqual(op.kind === "command" ? ["dry_run"] : []);
      }
      const success = entry.responses[String(op.status ?? 200)];
      expect(success, `${op.name} answers ${op.status ?? 200}`).toBeTruthy();
      expect(Object.keys(success?.headers ?? {})).toEqual(["X-Request-Id", "Idempotent-Replayed"]);
      for (const status of ["400", "401", "403", "404", "409", "415", "422"]) {
        expect(entry.responses[status], `${op.name} ${status}`).toBeTruthy();
      }
      expect(entry.security).toEqual([{ session: [] }]);
      expect(entry["x-ofrecord-tier"]).toBe(op.tier);
      expect(entry["x-ofrecord-tier-by-requirement-kind"]).toBe(
        op.tierByRequirementKind ? true : undefined,
      );
    }
  });
});
