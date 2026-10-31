import { readFileSync } from "node:fs";
import { sql, withSession } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganizationCommand } from "./create-organization.ts";
import { seedDevelopment } from "./seed.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

type Envelope = {
  meta: {
    actor: { id: string; display_name: string };
    organization_id: string;
    channel: string;
    request_id: string | null;
  };
};
type Failure = { error: { code: string; message: string; request_id: string | null } };

describe.skipIf(!hasDatabase())("the REST surface", () => {
  let t: TestApp;
  let projectId: string;
  let processId: string;
  let objectId: string;
  beforeAll(async () => {
    t = await testApp();
    const installed = await t.harness.installPurchaseRequest();
    projectId = installed.projectId;
    processId = installed.processId;
    objectId = installed.objectId;
  });
  afterAll(async () => {
    await t?.close();
  });

  const startBody = (vendor: string) =>
    JSON.stringify({
      process_id: processId,
      intake_values: {
        amount: { amount: "100", currency: "USD" },
        item: vendor,
        vendor,
        reason: "Because",
      },
    });

  it("answers 401 with no session, and carries the caller in every success", async () => {
    const anonymous = await t.app.request("/api/v1/whoami");
    expect(anonymous.status).toBe(401);
    expect(((await anonymous.json()) as Failure).error.code).toBe("not_signed_in");
    expect(anonymous.headers.get("x-request-id")).toBeTruthy();

    const response = await t.app.request("/api/v1/whoami", {
      headers: { cookie: await t.cookieFor("requester") },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Envelope & { actor: { id: string } };
    expect(body.actor.id).toBe(t.harness.people.requester.id);
    expect(body.meta).toMatchObject({
      actor: { id: t.harness.people.requester.id, display_name: "Riley Requester" },
      organization_id: t.harness.organization.organizationId,
      channel: "web",
    });
    expect(body.meta.request_id).toBe(response.headers.get("x-request-id"));
  });

  it("reads path fields from the path and the rest from the query, including a boolean spelled as text", async () => {
    await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: await t.headersFor("requester"),
      body: startBody("Query"),
    });
    const all = await t.app.request(`/api/v1/projects/${projectId}/cases?overdue=false&limit=5`, {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(all.status).toBe(200);
    const page = (await all.json()) as { items: { id: string }[]; next_cursor: string | null };
    expect(page.items.length).toBeGreaterThan(0);
    const overdue = await t.app.request(`/api/v1/projects/${projectId}/cases?overdue=true`, {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(((await overdue.json()) as { items: unknown[] }).items).toHaveLength(0);
    const bad = await t.app.request(`/api/v1/projects/${projectId}/cases?limit=nope`, {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(bad.status).toBe(400);
    const failure = (await bad.json()) as Failure & { issues: unknown[] };
    expect(failure.error.code).toBe("invalid");
    expect(failure.issues.length).toBeGreaterThan(0);
  });

  it("reads an id in upper case as the same id, for a caller who holds only project grants", async () => {
    const read = async (id: string, path = "") => {
      const response = await t.app.request(`/api/v1/projects/${id}${path}`, {
        headers: { cookie: await t.cookieFor("requester") },
      });
      expect(response.status, `${id}${path}`).toBe(200);
      return response.json();
    };
    const upper = projectId.toUpperCase();
    const items = async (id: string) =>
      ((await read(id, "/cases?limit=1")) as { items: unknown[] }).items;
    expect(await items(upper)).toEqual(await items(projectId));
    expect(((await read(upper)) as { id: string }).id).toBe(projectId);
    const bad = await t.app.request(`/api/v1/projects/${projectId}/cases?overdue=1`, {
      headers: { cookie: await t.cookieFor("requester") },
    });
    expect(((await bad.json()) as { issues: { path: string[] }[] }).issues[0]?.path).toEqual([
      "overdue",
    ]);
  });

  it("replays a write with the same idempotency key and marks the replay", async () => {
    const key = `key-${Date.now()}`;
    const first = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: await t.headersFor("requester", { "idempotency-key": key }),
      body: startBody("Replay"),
    });
    expect(first.status).toBe(201);
    expect(first.headers.get("idempotent-replayed")).toBeNull();
    const again = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: await t.headersFor("requester", { "idempotency-key": key }),
      body: startBody("Replay"),
    });
    expect(again.status).toBe(201);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    const [a, b] = [
      (await first.json()) as { case: { id: string } },
      (await again.json()) as { case: { id: string } },
    ];
    expect(b.case.id).toBe(a.case.id);
    const different = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: await t.headersFor("requester", { "idempotency-key": key }),
      body: startBody("Other"),
    });
    expect(different.status).toBe(422);
    expect(((await different.json()) as Failure).error.code).toBe("idempotency_mismatch");

    // A stored refusal replays too, and says so.
    const refusedKey = `refused-${Date.now()}`;
    const c = a.case;
    const refusedOnce = await t.app.request(`/api/v1/projects/${projectId}/cases/${c.id}/decide`, {
      method: "POST",
      headers: await t.headersFor("requester", { "idempotency-key": refusedKey }),
      body: JSON.stringify({ requirement_id: "documents", outcome: "Submit" }),
    });
    expect(refusedOnce.status).toBe(422);
    expect(refusedOnce.headers.get("idempotent-replayed")).toBeNull();
    const refusedAgain = await t.app.request(`/api/v1/projects/${projectId}/cases/${c.id}/decide`, {
      method: "POST",
      headers: await t.headersFor("requester", { "idempotency-key": refusedKey }),
      body: JSON.stringify({ requirement_id: "documents", outcome: "Submit" }),
    });
    expect(refusedAgain.status).toBe(422);
    expect(refusedAgain.headers.get("idempotent-replayed")).toBe("true");
    expect(((await refusedAgain.json()) as Failure & { refusal: unknown }).refusal).toBeTruthy();
  });

  it("answers a stale version with 409 and the current case, a refusal with 422 and its reason, and a preview writes nothing", async () => {
    const started = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: await t.headersFor("requester"),
      body: startBody("Conflict"),
    });
    const { case: c } = (await started.json()) as { case: { id: string; version: number } };
    const decide = async (body: Record<string, unknown>, query = "") =>
      t.app.request(`/api/v1/projects/${projectId}/cases/${c.id}/decide${query}`, {
        method: "POST",
        headers: await t.headersFor("requester"),
        body: JSON.stringify(body),
      });
    const stale = await decide({
      requirement_id: "documents",
      outcome: "Submit",
      expected_version: c.version + 5,
    });
    expect(stale.status).toBe(409);
    const conflict = (await stale.json()) as Failure & { current: { case: { version: number } } };
    expect(conflict.error.code).toBe("conflict");
    expect(conflict.current.case.version).toBe(c.version);

    const refused = await decide({ requirement_id: "documents", outcome: "Submit" });
    expect(refused.status).toBe(422);
    const refusal = (await refused.json()) as Failure & { refusal: { code: string } };
    expect(refusal.error.code).toBe("refused");
    expect(refusal.refusal.code).toBe("evidence-missing");

    const preview = await t.app.request(
      `/api/v1/projects/${projectId}/cases/${c.id}/add-requirement?dry_run=true`,
      {
        method: "POST",
        headers: await t.headersFor("admin"),
        body: JSON.stringify({
          reason: "Check it.",
          requirement: {
            id: "security",
            name: "Security review",
            kind: "review",
            dependsOn: ["documents"],
            satisfiedBy: { any: true },
            assignment: { role: "Legal" },
          },
        }),
      },
    );
    expect(preview.status).toBe(200);
    const previewed = (await preview.json()) as { dry_run: true; confirmation: string };
    expect(previewed.dry_run).toBe(true);
    expect(previewed.confirmation).toContain("Security review");
    const after = await t.app.request(`/api/v1/projects/${projectId}/cases/${c.id}`, {
      headers: { cookie: await t.cookieFor("admin") },
    });
    const evaluated = (await after.json()) as { case: { version: number } };
    expect(evaluated.case.version).toBe(c.version);
  });

  it("answers a start-case preview 200, since nothing is created", async () => {
    const vendor = `Preview ${Date.now()}`;
    const preview = await t.app.request(`/api/v1/projects/${projectId}/cases?dry_run=true`, {
      method: "POST",
      headers: await t.headersFor("requester"),
      body: startBody(vendor),
    });
    expect(preview.status).toBe(200);
    expect(((await preview.json()) as { dry_run: boolean }).dry_run).toBe(true);
    const listed = (await (
      await t.app.request(`/api/v1/projects/${projectId}/cases?limit=100`, {
        headers: { cookie: await t.cookieFor("admin") },
      })
    ).json()) as { items: { title: string }[] };
    expect(listed.items.map((c) => c.title)).not.toContain(vendor);
  });

  it("refuses a dry_run that is not true or false, running nothing, and false runs the command", async () => {
    const vendor = `Spelled ${Date.now()}`;
    const headers = await t.headersFor("requester");
    for (const value of ["1", "TRUE", "yes", "banana", ""]) {
      const response = await t.app.request(`/api/v1/projects/${projectId}/cases?dry_run=${value}`, {
        method: "POST",
        headers,
        body: startBody(vendor),
      });
      expect(response.status, value).toBe(400);
      const failure = (await response.json()) as Failure;
      expect(failure.error).toMatchObject({
        code: "invalid",
        message: "dry_run is true or false.",
      });
    }
    const started = await t.harness.startPurchase({ amount: "100", vendor: `${vendor} decide` });
    const decided = await t.app.request(
      `/api/v1/projects/${projectId}/cases/${started.case.id}/decide?dry_run=1`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ requirement_id: "documents", outcome: "Submit" }),
      },
    );
    expect(decided.status).toBe(400);
    const listed = await t.harness.run<{ items: { title: string; version: number; id: string }[] }>(
      "list-cases",
      "admin",
      { project_id: projectId, limit: 100 },
    );
    expect(listed.items.map((c) => c.title)).not.toContain(vendor);
    const real = await t.app.request(`/api/v1/projects/${projectId}/cases?dry_run=false`, {
      method: "POST",
      headers,
      body: startBody(vendor),
    });
    expect(real.status).toBe(201);
  });

  it("rehearses the dry run of a write that takes one, refuses the rest, and writes nothing", async () => {
    const admin = await t.headersFor("admin");
    /** 200 for a write whose contract takes a dry run, else 400 saying it cannot be previewed. */
    const preview = async (method: string, path: string, body: object = {}) => {
      const response = await t.app.request(`/api/v1${path}?dry_run=true`, {
        method,
        headers: admin,
        body: JSON.stringify(body),
      });
      if (response.status === 200) return;
      expect(response.status, path).toBe(400);
      expect(((await response.json()) as Failure).error.message, path).toBe(
        "This write cannot be previewed. Send it, and the server checks it.",
      );
    };
    // A client pinned to the first API version is answered as it was then.
    const pinned = await t.app.request(`/api/v1/projects?dry_run=true`, {
      method: "POST",
      headers: { ...admin, "OfRecord-Api-Version": "2026-10-11" },
      body: JSON.stringify({ name: "Pinned" }),
    });
    expect(pinned.status).toBe(400);
    expect(((await pinned.json()) as Failure).error.message).toBe(
      "Only a command can be previewed.",
    );
    const read = await t.app.request(`/api/v1/projects?dry_run=true`, { headers: admin });
    expect(read.status).toBe(400);
    expect(((await read.json()) as Failure).error).toMatchObject({
      code: "invalid",
      message: "A read changes nothing to preview.",
    });
    const objects = await t.harness.run<{ items: { id: string; name: string }[] }>(
      "list-objects",
      "admin",
      { project_id: projectId },
    );
    const object = objects.items.find((o) => o.id === objectId);
    if (!object) throw new Error("No object.");
    await preview("PATCH", `/objects/${object.id}`, { name: "Changed" });

    const attribute = await t.harness.run<{ id: string; name: string }>(
      "create-attribute",
      "admin",
      {
        object_id: object.id,
        name: "Preview note",
        slug: `preview-note-${Date.now()}`,
        type: "text",
      },
    );
    await preview("PATCH", `/attributes/${attribute.id}`, { name: "Changed" });
    await preview("POST", `/attributes/${attribute.id}/archive`);
    const attributes = await t.harness.run<{
      items: { id: string; name: string; archived_at: string | null }[];
    }>("list-attribute-definitions", "admin", { object_id: object.id });
    expect(attributes.items.find((a) => a.id === attribute.id)).toMatchObject({
      name: "Preview note",
      archived_at: null,
    });
    const objectsAfter = await t.harness.run<{ items: { id: string; name: string }[] }>(
      "list-objects",
      "admin",
      { project_id: projectId },
    );
    expect(objectsAfter.items.find((o) => o.id === object.id)?.name).toBe(object.name);

    const started = await t.harness.startPurchase({ amount: "100", vendor: "Kept vendor" });
    await preview("PATCH", `/records/${started.case.record_id}`, { values: { vendor: "Changed" } });
    const record = await t.harness.run<{ items: { values: { vendor?: unknown } }[] }>(
      "list-records",
      "admin",
      { object_id: object.id, limit: 100 },
    );
    expect(JSON.stringify(record.items)).not.toContain('"Changed"');

    const document = await t.harness.seedDocument({
      name: "Kept name",
      typeSlug: "quote",
      projectId,
    });
    await preview("PATCH", `/documents/${document.documentId}`, { name: "Changed" });
    const kept = await t.harness.run<{ document: { name: string } }>("get-document", "admin", {
      document_id: document.documentId,
    });
    expect(kept.document.name).toBe("Kept name");

    const project = await t.harness.run<{ id: string }>("create-project", "admin", {
      name: `Preview ${Date.now()}`,
    });
    await t.harness.run("archive-project", "admin", { project_id: project.id });
    await preview("POST", `/projects/${project.id}/restore`);
    const archived = await t.harness.run<{ archived_at: string | null }>("get-project", "admin", {
      project_id: project.id,
    });
    expect(archived.archived_at).not.toBeNull();
  });

  it("refuses text holding a NUL character as invalid at its field, a preview too, and never answers 500", async () => {
    type Issued = Failure & { issues: { path: unknown[]; message: string }[] };
    const send = async (path: string, body: unknown, method = "POST") => {
      const response = await t.app.request(`/api/v1/projects/${projectId}${path}`, {
        method,
        headers: await t.headersFor("admin"),
        body: JSON.stringify(body),
      });
      const failure = (await response.json()) as Issued;
      return {
        status: response.status,
        code: failure.error?.code,
        paths: failure.issues?.map((i) => i.path),
      };
    };
    const started = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: await t.headersFor("requester"),
      body: startBody("Nul"),
    });
    const { case: c } = (await started.json()) as { case: { id: string; version: number } };
    for (const query of ["?dry_run=true", ""]) {
      expect(await send(`/cases/${c.id}/close-case${query}`, { reason: "a\u0000b" })).toEqual({
        status: 400,
        code: "invalid",
        paths: [["reason"]],
      });
    }
    const after = (await (
      await t.app.request(`/api/v1/projects/${projectId}/cases/${c.id}`, {
        headers: { cookie: await t.cookieFor("admin") },
      })
    ).json()) as { case: { version: number; final_state: string | null } };
    expect(after.case).toMatchObject({ version: c.version, final_state: null });

    const intake = JSON.parse(startBody("a\u0000b")) as unknown;
    expect(await send("/cases", intake)).toEqual({
      status: 400,
      code: "invalid",
      paths: [["intake_values", "item"]],
    });
    expect(await send("/processes", { name: "a\u0000b", slug: "nul" })).toMatchObject({
      status: 400,
      paths: [["name"]],
    });
    expect(
      await send(`/processes/${processId}/versions`, {
        base_version_id: null,
        definition: { requirements: [{ name: "bad\u0000name" }] },
      }),
    ).toMatchObject({ status: 400, paths: [["definition", "requirements", 0, "name"]] });
    expect(await send("/views", { name: "a\u0000b", definition: {} })).toMatchObject({
      status: 400,
      paths: [["name"]],
    });
  });

  it("refuses a collection past its maximum, and a body or a recursive part nested past its limit, with one problem, fast, and never 500 (runtime R5-1)", async () => {
    type Issued = Failure & { issues: { path: (string | number)[]; message: string }[] };
    const send = async (path: string, body: unknown) => {
      const response = await t.app.request(`/api/v1/projects/${projectId}${path}`, {
        method: "POST",
        headers: await t.headersFor("admin"),
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      const failure = (await response.json()) as Issued;
      return { status: response.status, code: failure.error?.code, issues: failure.issues ?? [] };
    };
    const under = (issues: Issued["issues"], ...path: (string | number)[]) =>
      issues.filter((i) => path.every((p, n) => i.path[n] === p));
    // A list of 100,000 is refused as a whole: one problem, not one per item.
    const many = await send(`/processes/${processId}/versions`, {
      base_version_id: null,
      definition: { requirements: Array.from({ length: 100_000 }, () => ({})) },
    });
    expect(many).toMatchObject({ status: 400, code: "invalid" });
    expect(under(many.issues, "definition", "requirements")).toEqual([
      expect.objectContaining({ path: ["definition", "requirements"] }),
    ]);
    // A map of 100,000 keys is refused before any value is read.
    const intake = JSON.parse(startBody("Many")) as { intake_values: Record<string, unknown> };
    for (let i = 0; i < 100_000; i++) intake.intake_values[`field_${i}`] = { not: "a value" };
    const keys = await send("/cases", intake);
    expect(keys).toMatchObject({ status: 400, code: "invalid" });
    expect(keys.issues).toEqual([expect.objectContaining({ path: ["intake_values"] })]);
    // 100 levels of `not` pass the body's limit and stop at the recursive part's own (64), at its field.
    // Written as text: JSON.stringify recurses too, and would overflow first on the deeper ones.
    const nest = (inner: string, n = 100) => `${'{"not":'.repeat(n)}${inner}${"}".repeat(n)}`;
    const nested = await send(
      `/processes/${processId}/versions`,
      `{"base_version_id":null,"definition":{"requirements":[{"id":"deep","appliesWhen":${nest('{"table":"t","is":"-"}')}}]}}`,
    );
    expect(nested).toMatchObject({ status: 400, code: "invalid" });
    expect(under(nested.issues, "definition", "requirements", 0, "appliesWhen")).toEqual([
      expect.objectContaining({ path: ["definition", "requirements", 0, "appliesWhen"] }),
    ]);
    const view = await send(
      "/views",
      `{"name":"Deep","definition":{"filter":${nest('{"field":"title","op":"is","value":"x"}')}}}`,
    );
    expect(view).toMatchObject({ status: 400, code: "invalid" });
    expect(under(view.issues, "definition", "filter")).toEqual([
      expect.objectContaining({ path: ["definition", "filter"] }),
    ]);
    // 10,000 levels, about 70 KB, overflowed zod's recursive parse: a 500 and a logged stack. Any
    // body past 256 levels is now refused whole, before anything reads it.
    const deep = await send(
      "/views",
      `{"name":"Deep","definition":{"filter":${nest('{"field":"title","op":"is","value":"x"}', 10_000)}}}`,
    );
    expect(deep).toMatchObject({ status: 400, code: "invalid" });
    expect(deep.issues).toEqual([expect.objectContaining({ path: [] })]);
    // A caller pinned to 2026-10-11 has its body walked by that version's change module first,
    // which recursed: a 500 before the registry's count. The router counts before it.
    const pinned = await t.app.request(
      `/api/v1/projects/${projectId}/processes/${processId}/versions`,
      {
        method: "POST",
        headers: await t.headersFor("admin", { "ofrecord-api-version": "2026-10-11" }),
        body: `{"base_version_id":null,"definition":{"requirements":[{"id":"deep","appliesWhen":${nest('{"table":"t","is":"-"}', 20_000)}}]}}`,
      },
    );
    expect(pinned.status).toBe(400);
    expect(((await pinned.json()) as Issued).issues).toEqual([
      expect.objectContaining({ path: [] }),
    ]);
    // 200,000 levels of arrays with a NUL at the bottom, 400 KB: the NUL walk built each path by
    // `unshift`, which held the server for 9 seconds here and 7 minutes at the 4 MB limit.
    const started = performance.now();
    const nul = await send(
      "/views",
      `{"name":"Deep","definition":{"filter":${"[".repeat(200_000)}"\\u0000"${"]".repeat(200_000)}}}`,
    );
    expect(nul).toMatchObject({ status: 400, code: "invalid" });
    expect(nul.issues).toEqual([expect.objectContaining({ path: [] })]);
    expect(performance.now() - started).toBeLessThan(1000);
    // A free-form value 10,000 deep passed every contract and overflowed the idempotency hash: a 500.
    const keyed = await t.app.request("/api/v1/records", {
      method: "POST",
      headers: await t.headersFor("admin", { "idempotency-key": "deep-free-form-value" }),
      body: `{"object_id":"${crypto.randomUUID()}","values":{"x":${"[".repeat(10_000)}1${"]".repeat(10_000)}}}`,
    });
    expect(keyed.status).toBe(400);
    expect(((await keyed.json()) as Issued).issues).toEqual([
      expect.objectContaining({ path: [] }),
    ]);
  });

  it("refuses an Idempotency-Key longer than 255 characters as invalid", async () => {
    const response = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: await t.headersFor("requester", { "idempotency-key": "k".repeat(300) }),
      body: startBody("Long key"),
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as Failure).error.code).toBe("invalid");
  });

  it("refuses with 422 a version bound twice and the removal of a requirement still waiting, changing nothing", async () => {
    const started = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: await t.headersFor("requester"),
      body: startBody("Twice"),
    });
    const { case: c } = (await started.json()) as { case: { id: string } };
    const casePath = `/api/v1/projects/${projectId}/cases/${c.id}`;
    const quote = await t.harness.seedDocument({ name: "Quote", typeSlug: "quote", projectId });
    const post = async (command: string, person: "requester" | "admin", body: object) =>
      t.app.request(`${casePath}/${command}`, {
        method: "POST",
        headers: await t.headersFor(person),
        body: JSON.stringify(body),
      });
    const bind = {
      kind: "document",
      document_version_id: quote.versionIds[0],
      requirement_id: "documents",
    };
    expect((await post("add-evidence", "requester", bind)).status).toBe(200);
    const again = await post("add-evidence", "requester", bind);
    expect(again.status).toBe(422);
    expect(((await again.json()) as { refusal: { code: string } }).refusal.code).toBe(
      "evidence-already-added",
    );
    const evidence = await t.app.request(`${casePath}/evidence`, {
      headers: { cookie: await t.cookieFor("requester") },
    });
    const items = ((await evidence.json()) as { items: { document_version_id: string | null }[] })
      .items;
    expect(items.filter((i) => i.document_version_id === quote.versionIds[0])).toHaveLength(1);

    // Approval waits for the Reviewed milestone: removing it would end the case as approved.
    const removed = await post("remove-requirement", "admin", {
      requirement_id: "approval",
      reason: "Skip it.",
    });
    expect(removed.status).toBe(422);
    expect(
      ((await removed.json()) as { refusal: { code: string; message: string } }).refusal,
    ).toEqual({
      code: "blocked",
      message: "Approval cannot be removed yet because it waits for the Reviewed milestone.",
    });
    const read = await t.app.request(casePath, { headers: { cookie: await t.cookieFor("admin") } });
    expect(
      ((await read.json()) as { case: { final_state: string | null } }).case.final_state,
    ).toBeNull();
  });

  it("hides a project the caller holds nothing in, refuses a body that is not JSON, and refuses a form post from another site", async () => {
    const missing = await t.app.request(
      "/api/v1/projects/00000000-0000-7000-8000-000000000000/cases",
      {
        headers: { cookie: await t.cookieFor("requester") },
      },
    );
    expect(missing.status).toBe(404);
    const xml = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: { cookie: await t.cookieFor("requester"), "content-type": "application/xml" },
      body: "<vendor>x</vendor>",
    });
    expect(xml.status).toBe(415);
    const broken = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
      method: "POST",
      headers: await t.headersFor("requester"),
      body: "{ not json",
    });
    expect(broken.status).toBe(400);
    for (const body of ["[]", "null"]) {
      const notObject = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
        method: "POST",
        headers: await t.headersFor("requester"),
        body,
      });
      expect(notObject.status, body).toBe(400);
      expect(((await notObject.json()) as Failure).error).toMatchObject({
        code: "invalid",
        message: "Send the request body as a JSON object.",
      });
    }
    expect(((await broken.json()) as Failure).error.message).toBe(
      "Send the request body as a JSON object.",
    );
    const crossSite = await t.app.request("/auth/sign-out", {
      method: "POST",
      headers: {
        cookie: await t.cookieFor("requester"),
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://evil.example",
      },
      body: "",
    });
    expect(crossSite.status).toBe(403);
    const stillIn = await t.app.request("/api/v1/whoami", {
      headers: { cookie: await t.cookieFor("requester") },
    });
    expect(stillIn.status).toBe(200);
    // The same rule guards the API: a form post from elsewhere is refused, one from the app is not.
    const foreign = await t.app.request("/api/v1/comments", {
      method: "POST",
      headers: await t.headersFor("requester", {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://evil.example",
      }),
      body: "body=hello",
    });
    expect(foreign.status).toBe(403);
    const own = await t.app.request("/api/v1/comments", {
      method: "POST",
      headers: await t.headersFor("requester", {
        "content-type": "application/x-www-form-urlencoded",
        origin: new URL(t.profile.publicUrl).origin,
      }),
      body: "body=hello",
    });
    expect(own.status).toBe(415);
  });

  it("seeds the development organization once and completes a partial seed on the next run", async () => {
    const slug = `seed-${t.harness.slug}`;
    const first = await seedDevelopment(t.service, slug);
    // The template's Roles only: Requester, Finance and Legal, and Approver.
    expect(first).toMatchObject({ created: true, slug, invited: 3, granted: 4 });
    const again = await seedDevelopment(t.service, slug);
    expect(again).toMatchObject({
      created: false,
      organizationId: first.organizationId,
      invited: 0,
      granted: 0,
    });
    // Each holds the template's Roles on the Purchasing Project under the realm's name for them,
    // so the requester holds Requester and nothing that reads every case.
    const seeded = await t.service.findOrganization(slug);
    if (!seeded) throw new Error("The seeded organization is missing.");
    const held = await withSession(
      t.harness.db,
      { organizationId: seeded.id, actorId: seeded.systemActorId },
      (tx) =>
        tx.execute(
          `SELECT a.display_name, r.name AS role, p.slug AS project FROM role_grants g
             JOIN members m ON m.id = g.member_id JOIN actors a ON a.id = m.actor_id
             JOIN roles r ON r.id = g.role_id JOIN projects p ON p.id = g.project_id
            WHERE m.email IN ('approver@example.com', 'requester@example.com') AND g.revoked_at IS NULL
            ORDER BY a.display_name, r.name`,
        ),
    );
    expect(held.rows).toEqual([
      { display_name: "Ada Approver", role: "Approver", project: "purchasing" },
      { display_name: "Riley Requester", role: "Requester", project: "purchasing" },
    ]);
    // Its Members are the compose Keycloak realm's users, each under the realm's name for them.
    const realm = JSON.parse(
      readFileSync(new URL("../../../dev/keycloak/ofrecord-realm.json", import.meta.url), "utf8"),
    ) as { users: { email: string; firstName: string; lastName: string }[] };
    const members = await withSession(
      t.harness.db,
      { organizationId: seeded.id, actorId: seeded.systemActorId },
      (tx) =>
        tx.execute(
          "SELECT m.email, a.display_name FROM members m JOIN actors a ON a.id = m.actor_id ORDER BY m.email",
        ),
    );
    expect(members.rows).toEqual(
      realm.users
        .map((u) => ({ email: u.email, display_name: `${u.firstName} ${u.lastName}` }))
        .sort((a, b) => (a.email < b.email ? -1 : 1)),
    );
    // No project unless one is named: the administrator's first act is "New project".
    const created = await createOrganizationCommand(t.service, {
      name: "Acme",
      slug: `acme-${t.harness.slug}`,
      adminEmail: "admin@acme.example",
      adminName: "Avery Admin",
    });
    expect(created).toMatchObject({ created: true, projectId: null });
    const twice = await createOrganizationCommand(t.service, {
      name: "Acme",
      slug: `acme-${t.harness.slug}`,
      project: "Purchasing",
      adminEmail: "admin@acme.example",
      adminName: "Avery Admin",
    });
    expect(twice.created).toBe(false);
    const withProject = await createOrganizationCommand(t.service, {
      name: "Acme",
      slug: `acme-p-${t.harness.slug}`,
      project: "Purchasing",
      projectSlug: "buying",
      adminEmail: "admin@acme.example",
      adminName: "Avery Admin",
    });
    if (!withProject.created || !withProject.projectId) throw new Error("No project was created.");
    const project = await withSession(
      t.harness.db,
      { organizationId: withProject.organizationId, actorId: withProject.systemActorId },
      (tx) => tx.execute(sql`SELECT slug FROM projects WHERE id = ${withProject.projectId}`),
    );
    expect(project.rows).toEqual([{ slug: "buying" }]);
  });
});
