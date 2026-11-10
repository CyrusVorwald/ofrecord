import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { sessionSettings } from "@ofrecord/db/session";
import { databaseUrl } from "@ofrecord/db/testing";
import { type AppManifest, privateEventTypes } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isServiceError } from "../errors.ts";
import type { JobKind } from "../jobs/kind.ts";
import { enqueue } from "../jobs/queue.ts";
import { createWorker } from "../jobs/worker.ts";
import { ensureRole } from "../organization/writes.ts";
import type { CallerContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import {
  asOwner,
  atOnce,
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  readOneByOne,
  untilWaiting,
} from "../testing/harness.ts";
import { dispatch } from "./dispatch.ts";
import { post } from "./send.ts";
import { endExpiredWaits } from "./waits.ts";

/**
 * Webhooks against the Standard Webhooks spec OfRecord adopted and the leaders' practice (wave 5
 * fixes): a ping on creation and on request (GitHub's `ping`, Stripe's test event); retries, whose
 * jitter retries.test.ts holds, a 410 that turns the webhook off, and `Retry-After` honoured
 * (Standard Webhooks `spec/standard-webhooks.md`); a deadline for the whole try; an App's hosts
 * enforced as Slack's `outgoingDomains` are; and each list read with one query at a time.
 */

interface Received {
  headers: IncomingMessage["headers"];
  body: string;
}
interface Receiver {
  url: string;
  received: Received[];
  /** The status to answer the nth request with, which may wait on something first. */
  answer: (n: number, res: ServerResponse) => number | Promise<number>;
  close(): Promise<void>;
}

async function receiver(): Promise<Receiver> {
  const r: Pick<Receiver, "received" | "answer"> = { received: [], answer: () => 200 };
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", async () => {
      r.received.push({ headers: req.headers, body });
      res.statusCode = await r.answer(r.received.length, res);
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(r, {
    url: `http://127.0.0.1:${port}/hook`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
}

const signedBy = (secret: string, request: Received): boolean => {
  const id = String(request.headers["webhook-id"]);
  const timestamp = String(request.headers["webhook-timestamp"]);
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${request.body}`).digest("base64")}`;
  return String(request.headers["webhook-signature"]).split(" ").includes(expected);
};

const AUDIENCE = "http://localhost:3000/oauth/token";

const manifest = (patch: Partial<AppManifest> = {}): AppManifest => ({
  slug: "hook-app",
  name: "Hook app",
  api_version: "2026-10-11",
  scopes: [
    { operation: "list-cases", purpose: "Find what it filed." },
    { operation: "start-case", purpose: "File a purchase." },
    { operation: "create-webhook", purpose: "Hear when a purchase is decided." },
  ],
  hosts: [{ host: "127.0.0.1", purpose: "Its own receiver." }],
  ...patch,
});

type Delivery = {
  id: string;
  event_type: string;
  status: string;
  next_attempt_at: string | null;
  attempts: { status_code: number | null; error: string | null }[];
};

describe.skipIf(!hasDatabase())("webhooks, as the leaders send them", () => {
  let h: Harness;
  let hooks: Receiver;
  let processId: string;
  beforeAll(async () => {
    h = await createHarness();
    processId = (await h.installPurchaseRequest()).processId;
    hooks = await receiver();
  });
  afterAll(async () => {
    await hooks?.close();
    await h?.close();
  });

  const deliveries = async (webhookId: string, person: "admin" | "requester" = "admin") =>
    (
      await h.run<{ items: Delivery[] }>("list-webhook-deliveries", person, {
        webhook_id: webhookId,
      })
    ).items;
  const types = () => hooks.received.map((r) => JSON.parse(r.body).type as string);
  /** A Role whose export permission a test switches, so no other test's Role changes. */
  const exporter = () =>
    h.sql("admin", (tx) =>
      ensureRole(
        tx,
        { organizationId: h.organization.organizationId, actorId: h.people.admin.id },
        "Exporter",
        ["project.read", "project.export"],
      ),
    );

  let n = 0;
  async function asApp(patch: Partial<AppManifest> = {}): Promise<CallerContext> {
    const slug = `hook-app-${++n}`;
    const installed = await h.run<{ client_id: string; client_secret: string }>(
      "install-app",
      "admin",
      {
        manifest: manifest({ name: `Hook app ${n}`, ...patch, slug }),
        project_ids: [h.organization.projectId],
        sensitive: ["create-webhook"],
      },
    );
    const issued = await h.service.apps.issueToken({
      clientId: installed.client_id,
      clientSecret: installed.client_secret,
      audience: [AUDIENCE],
    });
    if (!issued.ok) throw new Error(issued.description);
    const resolved = await h.service.apps.resolve(issued.tokens.access_token);
    if (!resolved) throw new Error("The token did not resolve.");
    return resolved;
  }

  it("refuses chosen events that name none, at the events, with every other problem in one answer", async () => {
    const refused = await failure(
      h.run("create-webhook", "admin", { url: "not an address", events: [] }),
    );
    expect(refused.code).toBe("invalid");
    const paths = (refused.details?.issues as { path: string[] }[] | undefined)?.map((i) =>
      i.path.join("."),
    );
    expect(paths).toEqual(expect.arrayContaining(["events", "url"]));
  });

  it("pings a new webhook, signed and in its log, and again whenever its owner asks", async () => {
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const made = await h.run<{ id: string; secret: string }>("create-webhook", "admin", {
      url: hooks.url,
      events: ["case.command_applied"],
    });
    await h.drain();
    expect(types()).toEqual(["ping"]);
    const [ping] = hooks.received;
    expect(ping && signedBy(made.secret, ping)).toBe(true);
    expect(JSON.parse(ping?.body ?? "{}")).toEqual({
      id: expect.any(String),
      type: "ping",
      api_version: "2026-10-11",
      created_at: expect.any(String),
      data: { webhook_id: made.id },
    });
    const sent = await h.run<Delivery>("ping-webhook", "admin", { webhook_id: made.id });
    expect(sent).toMatchObject({ event_type: "ping", status: "pending" });
    await h.drain();
    expect(types()).toEqual(["ping", "ping"]);
    expect((await deliveries(made.id)).map((d) => [d.event_type, d.status])).toEqual([
      ["ping", "delivered"],
      ["ping", "delivered"],
    ]);
    expect((await failure(h.run("ping-webhook", "requester", { webhook_id: made.id }))).code).toBe(
      "not_found",
    );
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  it("waits as long as a receiver's Retry-After asks, when that is longer than the schedule", async () => {
    hooks.received.length = 0;
    hooks.answer = (_n, res) => {
      res.setHeader("retry-after", "7200");
      return 503;
    };
    const made = await h.run<{ id: string }>("create-webhook", "admin", {
      url: hooks.url,
      events: ["case.command_applied"],
    });
    await h.drain();
    const [ping] = await deliveries(made.id);
    const wait = (Date.parse(ping?.next_attempt_at ?? "") - h.clock.now().getTime()) / 60_000;
    expect(wait).toBeGreaterThanOrEqual(119.9);
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  it("turns a webhook off when its receiver answers 410 Gone, and tells its owner", async () => {
    hooks.received.length = 0;
    hooks.answer = () => 410;
    const made = await h.run<{ id: string }>("create-webhook", "requester", {
      url: hooks.url,
      events: ["case.command_applied"],
    });
    await h.drain();
    const read = await h.run<{ status: string; disabled_reason: string }>(
      "get-webhook",
      "requester",
      { webhook_id: made.id },
    );
    expect(read).toMatchObject({
      status: "disabled",
      disabled_reason: "receiver_gone",
    });
    expect(hooks.received).toHaveLength(1);
    const told = await h.sql("system", (tx) =>
      rows<{ what: string }>(
        tx,
        sql`SELECT detail->>'what' AS what FROM notifications
             WHERE actor_id = ${h.people.requester.id} AND kind = 'job_failed' AND detail->>'job_kind' = 'webhook-deliver'`,
      ),
    );
    expect(told.map((t) => t.what)).toContain(
      `send events to 127.0.0.1:${new URL(hooks.url).port}`,
    );
    await h.run("delete-webhook", "requester", { webhook_id: made.id });
  });

  it("deletes a webhook once when two deletes arrive at once, and answers both (review S1)", async () => {
    hooks.answer = () => 200;
    const made = await h.run<{ id: string }>("create-webhook", "admin", { url: hooks.url });
    const deleteIt = () =>
      h.run<{ id: string }>("delete-webhook", "admin", { webhook_id: made.id });
    const both = await atOnce(
      h,
      "admin",
      sql`SELECT 1 FROM webhooks WHERE id = ${made.id} FOR UPDATE`,
      [deleteIt, deleteIt],
    );
    expect(both.map((b) => (b.status === "fulfilled" ? b.value.id : b.reason))).toEqual([
      made.id,
      made.id,
    ]);
    expect(await h.auditDetails("webhook.deleted", made.id)).toHaveLength(1);
  });

  it("never leaves a delivery pending with no try queued when a try throws", async () => {
    // Static review B6: one try per job, so a throw used to strand the delivery for ever.
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const made = await h.run<{ id: string }>("create-webhook", "admin", { url: hooks.url });
    // A secret that no longer opens makes the try throw before anything is sent.
    const kms = h.deps.ports.kms;
    const decrypt = kms.decrypt;
    kms.decrypt = () => Promise.reject(new Error("The key is away."));
    try {
      await h.drain();
    } finally {
      kms.decrypt = decrypt;
    }
    expect(hooks.received).toEqual([]);
    const [ping] = await deliveries(made.id);
    expect(ping).toMatchObject({ status: "pending", next_attempt_at: expect.any(String) });
    expect(ping?.attempts.at(-1)?.error).toBe("OfRecord could not send it: The key is away.");
    const queued = await h.sql("system", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM jobs WHERE kind = 'webhook-deliver' AND completed_at IS NULL AND payload->>'delivery_id' = ${ping?.id ?? ""}`,
      ),
    );
    expect(queued).toHaveLength(1);
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  it("emits a change as each try is logged, so an open log shows a try sent again", async () => {
    // Exploratory X-S9: the try runs in a job after the write returned.
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const made = await h.run<{ id: string }>("create-webhook", "admin", { url: hooks.url });
    await h.drain();
    const [delivery] = await deliveries(made.id);
    const before = await h.sql("system", (tx) =>
      one<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM events WHERE type = 'webhook.changed' AND subject_id = ${made.id}`,
      ),
    );
    await h.run("redeliver-webhook", "admin", {
      webhook_id: made.id,
      delivery_id: delivery?.id,
    });
    await h.drain();
    const after = await h.sql("system", (tx) =>
      one<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM events WHERE type = 'webhook.changed' AND subject_id = ${made.id}`,
      ),
    );
    expect((after?.n ?? 0) - (before?.n ?? 0)).toBe(1);
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  it("lists several webhooks and the installations, each list read with one query at a time, and pages the webhooks", async () => {
    // Exploratory X-S4: pg 9 refuses a query on a client already running one. The suite's overlap
    // guard (db testing/one-query.ts) fails this test if either list sends two at once.
    const made: string[] = [];
    for (let i = 0; i < 3; i++)
      made.push(
        (await h.run<{ id: string }>("create-webhook", "admin", { url: `${hooks.url}${i}` })).id,
      );
    const listed = await h.run<{ items: { id: string }[] }>("list-webhooks", "admin", {});
    expect(listed.items.map((w) => w.id)).toEqual(expect.arrayContaining(made));
    // One row a page, newest first (quality schemas A-16).
    const read = await readOneByOne<{ id: string }>(h, "list-webhooks", "admin");
    expect(read.pages).toBeGreaterThan(1);
    expect(read.byOne).toEqual(read.whole);
    expect(read.whole.slice(0, 3).map((w) => w.id)).toEqual([...made].reverse());
    await h.run("list-installations", "admin", {});
    for (const id of made) await h.run("delete-webhook", "admin", { webhook_id: id });
  });

  it("lets an App send only to the hosts its approved manifest names, at creation and at every try", async () => {
    // Static review B2, as Slack enforces a manifest's outgoing domains at runtime.
    const app = await asApp({ hosts: [{ host: "hooks.example.com", purpose: "Its receiver." }] });
    const refused = await failure(h.run("create-webhook", app, { url: hooks.url }));
    expect(refused.message).toBe(
      "Hook app 1 was approved to send to hooks.example.com only, and 127.0.0.1 is not one of them.",
    );
    const callback = await failure(
      h.run("start-case", app, {
        project_id: h.organization.projectId,
        process_id: processId,
        intake_values: {
          amount: { amount: "1200", currency: "USD" },
          item: "Northwind",
          vendor: "Northwind",
          reason: "Laptops",
        },
        callback: { url: hooks.url },
      }),
    );
    expect(callback.message).toBe(refused.message);
    // A host the manifest named, later taken out of it, gets no more tries.
    const other = await asApp();
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const made = await h.run<{ id: string; installation_id: string }>("create-webhook", other, {
      url: hooks.url,
    });
    await asOwner(
      h,
      ["installations"],
      sql.raw(
        `UPDATE installations SET manifest = manifest - 'hosts' WHERE id = '${made.installation_id}'`,
      ),
    );
    await h.drain();
    expect(hooks.received).toEqual([]);
    const [ping] = await deliveries(made.id);
    expect(ping).toMatchObject({ status: "cancelled" });
    expect(ping?.attempts.at(-1)?.error).toBe(
      "Hook app 2 was approved to send to no host, and 127.0.0.1 is not one of them.",
    );
  });

  it("gives up a try that drips its answer past the deadline, whatever the socket's idle time", async () => {
    // Static review B6: a slow-drip receiver outlived the lease and was posted twice.
    const server = createServer((_req, res) => {
      res.writeHead(200);
      const timer = setInterval(() => res.write("."), 50);
      res.on("close", () => clearInterval(timer));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const sent = await post(
        `http://127.0.0.1:${port}/drip`,
        {},
        "{}",
        { hosts: null, private_addresses: true, http: true },
        { deadlineMs: 400 },
      );
      expect(sent).toMatchObject({
        status: null,
        error: "The receiver did not answer within 0.4 seconds.",
      });
      expect(sent.durationMs).toBeLessThan(2000);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("turns a removed member's webhooks off, which deliver what they read", async () => {
    // Static review B14.
    const leaver = await h.addMember("leaver", "Lee Leaver", "Requester");
    const made = await h.run<{ id: string }>("create-webhook", leaver, { url: hooks.url });
    const member = await h.sql("system", (tx) =>
      one<{ id: string }>(tx, sql`SELECT id FROM members WHERE actor_id = ${leaver.actor.id}`),
    );
    await h.run("remove-member", "admin", { member_id: member?.id });
    const read = await h.run<{ status: string; disabled_reason: string }>("get-webhook", "admin", {
      webhook_id: made.id,
    });
    expect(read).toMatchObject({
      status: "disabled",
      disabled_reason: "owner_removed",
    });
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  it("sends an App's webhook only what its Projects hold and its own Installation, never the Organization's members", async () => {
    // Static review B4.
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const app = await asApp();
    const made = await h.run<{ id: string }>("create-webhook", app, { url: hooks.url });
    await h.drain();
    hooks.received.length = 0;
    await h.addMember("newcomer", "Nia Newcomer", "Requester");
    await h.run("update-role", "admin", {
      role_id: await exporter(),
      permissions: { "project.export": false },
    });
    await h.startPurchase({ amount: "620" });
    await h.drain();
    const heard = types();
    expect(heard).not.toContain("member.changed");
    expect(heard).not.toContain("role_grant.changed");
    expect(heard).not.toContain("role.changed");
    expect(heard.length).toBeGreaterThan(0);
    await h.run("delete-webhook", app, { webhook_id: made.id });
  });

  it("sends a Member's webhook that asks for it a Role's change, as its owner reads the Role", async () => {
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const made = await h.run<{ id: string }>("create-webhook", "admin", {
      url: hooks.url,
      events: ["role.changed"],
    });
    // A Role of its own, made without export, so switching export on changes it whatever ran before.
    const role = await h.sql("admin", (tx) =>
      ensureRole(
        tx,
        { organizationId: h.organization.organizationId, actorId: h.people.admin.id },
        "Exporter for a Member's webhook",
        ["project.read"],
      ),
    );
    await h.run("update-role", "admin", { role_id: role, permissions: { "project.export": true } });
    await h.drain();
    const sent = hooks.received.map((r) => JSON.parse(r.body)).filter((e) => e.type !== "ping");
    expect(sent).toEqual([
      expect.objectContaining({
        type: "role.changed",
        data: { subject_id: role, project_id: null, case_id: null },
      }),
    ]);
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  it("never sends a private event to a webhook with All events, whose owner reads it", async () => {
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const { displayName } = h.people.admin;
    const made = await h.run<{ id: string }>("create-webhook", "admin", { url: hooks.url });
    try {
      await h.drain();
      hooks.received.length = 0;
      // One event of each private type in the administrator's Project, which they read as its
      // writer, context.changed among them (a case's linked item).
      const told = await h.sql("admin", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, payload, occurred_at, created_by_actor_id)
              SELECT gen_random_uuid(), ${h.organization.organizationId}, ${h.organization.projectId}, type,
                     gen_random_uuid(), '{}', now(), ${h.people.admin.id}
                FROM unnest(${textArray([...privateEventTypes])}) AS type
              RETURNING id`,
        ),
      );
      await h.run("update-my-profile", "admin", { display_name: "Renamed Administrator" });
      await h.drain();
      const read = await h.sql("admin", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM events WHERE id = ANY(${uuidArray(told.map((e) => e.id))})`,
        ),
      );
      expect(read).toHaveLength(privateEventTypes.length);
      // The hook is live and heard the rename that came after.
      expect(types()).toContain("member.changed");
      for (const type of privateEventTypes) expect(types()).not.toContain(type);
    } finally {
      await h.run("delete-webhook", "admin", { webhook_id: made.id });
      await h.run("update-my-profile", "admin", { display_name: displayName });
      await h.drain();
      hooks.received.length = 0;
    }
  });

  it("never sends a person's own preference change, even to their own webhook with All events", async () => {
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const { displayName, memberId } = h.people.requester;
    const made = await h.run<{ id: string }>("create-webhook", "requester", { url: hooks.url });
    try {
      await h.drain();
      hooks.received.length = 0;
      await h.run("update-my-preferences", "requester", { theme: "dark" });
      await h.run("update-my-profile", "requester", { display_name: "Renamed Requester" });
      await h.drain();
      // The change was told, and the person reads it; the hook is live and heard the rename.
      const told = await h.sql("requester", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM events WHERE type = 'preferences.changed' AND subject_id = ${memberId}`,
        ),
      );
      expect(told.length).toBeGreaterThan(0);
      expect(types()).toContain("member.changed");
      expect(types()).not.toContain("preferences.changed");
      // Nor may a webhook ask for it.
      const refused = await failure(
        h.run("create-webhook", "requester", { url: hooks.url, events: ["preferences.changed"] }),
      );
      expect(refused.code).toBe("invalid");
      expect(
        (refused.details?.issues as { path: string[] }[] | undefined)?.map((i) => i.path[0]),
      ).toEqual(["events"]);
    } finally {
      // Gone before the restores below, so they reach no later test's receiver.
      await h.run("delete-webhook", "requester", { webhook_id: made.id });
      await h.run("update-my-preferences", "requester", { theme: "system" });
      await h.run("update-my-profile", "requester", { display_name: displayName });
      await h.drain();
      hooks.received.length = 0;
    }
  });

  it("keeps a callback's address sealed, shows it without its query, and forgets it once the wait is over", async () => {
    // Static review B8: a callback URL can carry a capability signature, as Power Automate's sig= does.
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const app = await asApp({
      scopes: [...manifest().scopes, { operation: "get-case", purpose: "Read a purchase." }],
    });
    const url = `${hooks.url}?sig=capability-secret`;
    const started = await h.run<{ case: { id: string }; callback: { id: string } }>(
      "start-case",
      app,
      {
        project_id: h.organization.projectId,
        process_id: processId,
        intake_values: {
          amount: { amount: "1200", currency: "USD" },
          item: "Northwind",
          vendor: "Northwind",
          reason: "Laptops",
        },
        callback: { url },
      },
    );
    const stored = () =>
      h.sql("system", (tx) =>
        one<{ url: string; url_sealed: string | null }>(
          tx,
          sql`SELECT url, url_sealed FROM case_callbacks WHERE id = ${started.callback.id}`,
        ),
      );
    const before = await stored();
    expect(before?.url).toBe(`${hooks.url}?…`);
    expect(before?.url_sealed ?? "").not.toContain("capability-secret");
    await h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      reason: "Not needed",
    });
    await h.drain();
    expect(hooks.received.at(-1)?.headers["webhook-id"]).toBeDefined();
    expect(hooks.received.map((r) => JSON.parse(r.body).type)).toContain("case_callback.ended");
    expect((await stored())?.url_sealed).toBeNull();
    const logged = await h.sql("system", (tx) =>
      rows<{ url: string }>(
        tx,
        sql`SELECT a.url FROM webhook_delivery_attempts a JOIN webhook_deliveries d ON d.id = a.delivery_id
             WHERE d.case_callback_id = ${started.callback.id}`,
      ),
    );
    expect(logged.map((l) => l.url)).toEqual([`${hooks.url}?…`]);
  });

  it("logs every try that left when two tries of one delivery run at once", async () => {
    // Dynamic DT-2: both were sent, but the second's log row failed on its number.
    hooks.received.length = 0;
    hooks.answer = () => 200;
    const made = await h.run<{ id: string }>("create-webhook", "admin", { url: hooks.url });
    await h.drain();
    const [delivery] = await deliveries(made.id);
    const before = hooks.received.length;
    await Promise.all([
      h.run("redeliver-webhook", "admin", { webhook_id: made.id, delivery_id: delivery?.id }),
      h.run("redeliver-webhook", "admin", { webhook_id: made.id, delivery_id: delivery?.id }),
    ]);
    // One claim runs both jobs at once, as a worker with free slots does.
    await h.worker.runOnce();
    await h.drain();
    const sent = hooks.received.length - before;
    const logged = await h.sql("system", (tx) =>
      one<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM webhook_delivery_attempts WHERE delivery_id = ${delivery?.id ?? ""} AND requested_by_actor_id IS NOT NULL`,
      ),
    );
    expect(sent).toBe(2);
    expect(logged?.n).toBe(sent);
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  /** A Case an App starts with a callback to the receiver, and the App's caller. */
  async function waitingCase(expiresAt?: Date) {
    const app = await asApp({
      scopes: [
        ...manifest().scopes,
        { operation: "cancel-case-callback", purpose: "Stop waiting on a purchase." },
      ],
    });
    const started = await h.run<{ case: { id: string }; callback: { id: string } }>(
      "start-case",
      app,
      {
        project_id: h.organization.projectId,
        process_id: processId,
        intake_values: {
          amount: { amount: "300", currency: "USD" },
          item: "Contoso",
          vendor: "Contoso",
          reason: "Chairs",
        },
        callback: {
          url: `${hooks.url}?sig=wait-secret`,
          ...(expiresAt ? { expires_at: expiresAt.toISOString() } : {}),
        },
      },
    );
    const wait = () =>
      h.sql("system", (tx) =>
        one<{ end_reason: string | null; sealed: boolean }>(
          tx,
          sql`SELECT end_reason, url_sealed IS NOT NULL AS sealed FROM case_callbacks WHERE id = ${started.callback.id}`,
        ),
      );
    return { app, started, wait };
  }

  it("forgets a callback's address at once when its own App cancels the wait, which sends nothing", async () => {
    hooks.answer = () => 200;
    const { app, started, wait } = await waitingCase();
    await h.drain();
    hooks.received.length = 0;
    await h.run("cancel-case-callback", app, { case_callback_id: started.callback.id });
    await h.drain();
    expect(await wait()).toEqual({ end_reason: "cancelled", sealed: false });
    expect(hooks.received).toEqual([]);
  });

  it("answers a callback not found to a member who is neither its App nor a manager of its project, and keeps the wait", async () => {
    const { started, wait } = await waitingCase();
    await expect(
      h.run("cancel-case-callback", "requester", { case_callback_id: started.callback.id }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    expect(await wait()).toEqual({ end_reason: null, sealed: true });
  });

  it("answers a webhook not found to delete for a member who neither owns it nor administers, and keeps it", async () => {
    const made = await h.run<{ id: string }>("create-webhook", "admin", {
      url: hooks.url,
      events: ["case.command_applied"],
    });
    await expect(h.run("delete-webhook", "requester", { webhook_id: made.id })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_found"),
    );
    const kept = await h.sql("system", (tx) =>
      one<{ deleted_at: Date | null }>(
        tx,
        sql`SELECT deleted_at FROM webhooks WHERE id = ${made.id}`,
      ),
    );
    expect(kept).toEqual({ deleted_at: null });
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  it("ends a callback past its expiry in maintenance, though its Case is quiet, and forgets its address", async () => {
    hooks.answer = () => 200;
    const { started, wait } = await waitingCase(new Date(h.clock.now().getTime() + 3_600_000));
    await h.drain();
    expect(await wait()).toEqual({ end_reason: null, sealed: true });
    h.clock.advance(2 * 3_600_000);
    // The worker finds expired waits by the database's clock, which a test cannot move.
    await asOwner(
      h,
      // Its owner-scope check reads the case.
      ["case_callbacks", "cases"],
      sql`UPDATE case_callbacks SET expires_at = now() - interval '1 minute' WHERE id = ${started.callback.id}`,
    );
    await h.worker.maintenance();
    expect(await wait()).toEqual({ end_reason: "expired", sealed: false });
  });

  // svc-infra review O-1: one System transaction for every Organization, each maintenance minute.
  it("opens no System transaction for an Organization with no expired wait", async () => {
    await endExpiredWaits(h.db, h.clock.now(), (e) => {
      throw e;
    });
    const connect = vi.spyOn(h.db.$client, "connect");
    try {
      const ended = await endExpiredWaits(h.db, h.clock.now(), (e) => {
        throw e;
      });
      expect(ended).toBe(0);
      // The worker's one read of which Organizations have one, and nothing more.
      expect(connect).toHaveBeenCalledTimes(1);
    } finally {
      connect.mockRestore();
    }
  });

  it("leaves a delivery cancelled when its webhook is deleted while a try that fails is in flight", async () => {
    hooks.received.length = 0;
    const made = await h.run<{ id: string }>("create-webhook", "admin", { url: hooks.url });
    hooks.answer = async () => {
      await h.run("delete-webhook", "admin", { webhook_id: made.id });
      return 500;
    };
    try {
      await h.drain();
    } finally {
      hooks.answer = () => 200;
    }
    expect(hooks.received).toHaveLength(1);
    const [ping] = await h.sql("system", (tx) =>
      rows<{ id: string; status: string; next_attempt_at: Date | null }>(
        tx,
        sql`SELECT id, status, next_attempt_at FROM webhook_deliveries WHERE webhook_id = ${made.id}`,
      ),
    );
    expect(ping).toMatchObject({ status: "cancelled", next_attempt_at: null });
    const queued = await h.sql("system", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM jobs WHERE kind = 'webhook-deliver' AND completed_at IS NULL AND payload->>'delivery_id' = ${ping?.id ?? ""}`,
      ),
    );
    expect(queued).toEqual([]);
  });

  it("neither turns off nor tells the owner of a webhook deleted while a try its receiver ends is in flight", async () => {
    hooks.received.length = 0;
    const made = await h.run<{ id: string }>("create-webhook", "requester", { url: hooks.url });
    hooks.answer = async () => {
      await h.run("delete-webhook", "requester", { webhook_id: made.id });
      return 410;
    };
    try {
      await h.drain();
    } finally {
      hooks.answer = () => 200;
    }
    expect(hooks.received).toHaveLength(1);
    const hook = await h.sql("system", (tx) =>
      one<{ status: string }>(tx, sql`SELECT status FROM webhooks WHERE id = ${made.id}`),
    );
    expect(hook?.status).toBe("active");
    expect(await h.auditDetails("webhook.disabled", made.id)).toEqual([]);
    const told = await h.sql("system", (tx) =>
      rows(
        tx,
        sql`SELECT n.id FROM notifications n JOIN webhook_deliveries d ON n.key LIKE 'job_failed:' || d.id || ':%'
             WHERE d.webhook_id = ${made.id}`,
      ),
    );
    expect(told).toEqual([]);
  });

  it("queues one dispatch for a burst of writes while it waits", async () => {
    hooks.answer = () => 200;
    const made = await h.run<{ id: string }>("create-webhook", "admin", { url: hooks.url });
    await h.drain();
    const pending = () =>
      h.sql("system", (tx) =>
        rows(
          tx,
          sql`SELECT id FROM jobs WHERE kind = 'webhooks-dispatch' AND completed_at IS NULL AND locked_at IS NULL`,
        ),
      );
    expect(await pending()).toEqual([]);
    await h.startPurchase({ amount: "10", vendor: "Burst one", reason: "Pens" });
    await h.startPurchase({ amount: "10", vendor: "Burst two", reason: "Pens" });
    expect(await pending()).toHaveLength(1);
    await h.drain();
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  it("rotates a secret twice at once and leaves one secret without an expiry", async () => {
    const made = await h.run<{ id: string }>("create-webhook", "admin", { url: hooks.url });
    await h.drain();
    // Both rotations wait on the current secret, so neither sees the other's new one first.
    const blocker = new Client({ connectionString: databaseUrl() });
    await blocker.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SET LOCAL ROLE ofrecord_app");
      const settings = sessionSettings({
        actorId: h.people.admin.id,
        organizationId: h.organization.organizationId,
      });
      for (const [name, value] of settings)
        await blocker.query("SELECT set_config($1, $2, true)", [name, value]);
      const locked = await blocker.query(
        "SELECT 1 FROM signing_secrets WHERE webhook_id = $1 FOR UPDATE",
        [made.id],
      );
      expect(locked.rowCount).toBe(1);
      const rotate = () =>
        h.run("rotate-webhook-secret", "admin", {
          webhook_id: made.id,
          previous_expires_in_hours: 1,
        });
      const both = Promise.allSettled([rotate(), rotate()]);
      await untilWaiting(h, sql`wait_event_type = 'Lock'`, 2);
      await blocker.query("COMMIT");
      expect((await both).map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      await blocker.end();
    }
    const current = await h.sql("system", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM signing_secrets WHERE webhook_id = ${made.id} AND expires_at IS NULL`,
      ),
    );
    expect(current).toHaveLength(1);
    await h.run("delete-webhook", "admin", { webhook_id: made.id });
  });

  /** The System Actor's id, whose session ends a wait as the dispatch does. */
  const systemActor = async () =>
    (
      await h.sql("system", (tx) =>
        one<{ id: string }>(
          tx,
          sql`SELECT system_actor_id AS id FROM organizations WHERE id = ${h.organization.organizationId}`,
        ),
      )
    )?.id as string;

  it("sends no cancelled message for a cancel that waited on the Case's end, which ended the wait first", async () => {
    hooks.answer = () => 200;
    const { started, wait } = await waitingCase();
    await h.drain();
    const blocker = new Client({ connectionString: databaseUrl() });
    await blocker.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SET LOCAL ROLE ofrecord_app");
      const settings = sessionSettings({
        actorId: await systemActor(),
        organizationId: h.organization.organizationId,
      });
      for (const [name, value] of settings)
        await blocker.query("SELECT set_config($1, $2, true)", [name, value]);
      await blocker.query("SELECT id FROM case_callbacks WHERE id = $1 FOR UPDATE", [
        started.callback.id,
      ]);
      // A person cancels while the dispatch holds the wait to end it at the Case's end.
      const cancel = h.run("cancel-case-callback", "admin", {
        case_callback_id: started.callback.id,
      });
      await untilWaiting(h, sql`wait_event_type = 'Lock'`);
      await blocker.query(
        "UPDATE case_callbacks SET ended_at = now(), end_reason = 'case_ended' WHERE id = $1",
        [started.callback.id],
      );
      await blocker.query("COMMIT");
      await cancel;
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      await blocker.end();
    }
    expect((await wait())?.end_reason).toBe("case_ended");
    const cancelled = await h.sql("system", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM webhook_deliveries WHERE case_callback_id = ${started.callback.id}
              AND body->>'type' = 'case_callback.cancelled'`,
      ),
    );
    expect(cancelled).toEqual([]);
  });

  /** A worker that runs the dispatch alone, counting the transactions it opens. */
  const countingDispatch = () => {
    const counted = { transactions: 0 };
    const perform = dispatch.perform as NonNullable<JobKind["perform"]>;
    const kind: JobKind = {
      maxAttempts: dispatch.maxAttempts,
      leaseSeconds: dispatch.leaseSeconds,
      perform: (job, view) =>
        perform(job, {
          ...view,
          transaction: (fn, channel) => {
            counted.transactions++;
            return view.transaction(fn, channel);
          },
        }),
    };
    const worker = createWorker({
      ...h.deps,
      id: `dispatch-${h.slug}-${Math.random().toString(36).slice(2, 6)}`,
      organizations: [h.organization.organizationId],
      kinds: { [dispatch.name]: kind },
    });
    return { counted, worker };
  };
  const queueDispatch = () =>
    h.sql("admin", (tx) =>
      enqueue(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.admin.id,
          now: h.clock.now(),
        },
        { kind: dispatch.name, payload: {}, key: dispatch.name, keyMode: "waiting" },
      ),
    );

  it("reads a wait far behind a batch at a time in one run, so the Case's end reaches it", async () => {
    hooks.answer = () => 200;
    const { started, wait } = await waitingCase();
    await h.drain();
    // More events on the Case than one batch reads, none a wait hears of, before its end.
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, case_id, payload, occurred_at, created_by_actor_id)
            SELECT gen_random_uuid(), ${h.organization.organizationId}, ${h.organization.projectId}, 'case.viewed',
                   ${started.case.id}, ${started.case.id}, '{}', now(), ${h.people.admin.id}
              FROM generate_series(1, 250)`,
      ),
    );
    await h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      reason: "Not needed",
    });
    await queueDispatch();
    const { worker } = countingDispatch();
    await worker.runOnce();
    expect((await wait())?.end_reason).toBe("case_ended");
    await h.drain();
  });

  it("opens no transaction for a wait whose Case has nothing new", async () => {
    hooks.answer = () => 200;
    const quiet = await waitingCase();
    const busy = await waitingCase();
    await h.drain();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, case_id, payload, occurred_at, created_by_actor_id)
            VALUES (gen_random_uuid(), ${h.organization.organizationId}, ${h.organization.projectId}, 'case.viewed',
                    ${busy.started.case.id}, ${busy.started.case.id}, '{}', now(), ${h.people.admin.id})`,
      ),
    );
    const live = await h.sql("system", (tx) =>
      one<{ webhooks: number; waits: number }>(
        tx,
        sql`SELECT (SELECT count(*)::int FROM webhooks WHERE status = 'active' AND deleted_at IS NULL) AS webhooks,
                   (SELECT count(*)::int FROM case_callbacks WHERE ended_at IS NULL) AS waits`,
      ),
    );
    expect(live?.waits).toBeGreaterThanOrEqual(2);
    await queueDispatch();
    const { counted, worker } = countingDispatch();
    await worker.runOnce();
    // The list, each live webhook's read, and the one wait with something new.
    expect(counted.transactions).toBe(1 + (live?.webhooks ?? 0) + 1);
    expect((await quiet.wait())?.end_reason).toBeNull();
  });
});
