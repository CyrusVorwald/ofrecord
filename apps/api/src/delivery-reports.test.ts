import { databaseUrl } from "@ofrecord/db/testing";
import { type DeliveryReport, type EmailPort, PortError } from "@ofrecord/ports";
import { sql } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { DELIVERY_REPORTS_PATH } from "./delivery-reports.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * The mail provider's reports (docs/api-surface.md, Notices, Delivery failures), through an email
 * adapter that reads them as SES's does: proven by the provider first, then recorded.
 */
const reportingEmail = (send: EmailPort["send"]): EmailPort => ({
  send,
  deliveryReports: {
    async read(request) {
      if (request.headers.get("authorization") === "Basic away")
        throw new PortError("provider_error", "The provider's certificate could not be read.");
      if (request.headers.get("authorization") !== "Basic right") {
        throw new PortError("unauthorized", "Not the provider.");
      }
      const body = (await request.json().catch(() => null)) as
        | (Omit<DeliveryReport, "at"> & { at: string })[]
        | null;
      if (!Array.isArray(body)) throw new PortError("invalid_input", "Not a report.");
      return body.map((r) => ({ ...r, at: new Date(r.at) }));
    },
  },
});

describe.skipIf(!hasDatabase())("delivery reports and opened links", () => {
  let t: TestApp;
  let reporting: ReturnType<typeof createApp>;
  const lines: string[] = [];
  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    await t.harness.installPurchaseRequest();
    const email = reportingEmail((m) => t.profile.ports.email.send(m));
    reporting = createApp({
      profile: { ...t.profile, ports: { ...t.profile.ports, email } },
      db: t.harness.db,
      databaseUrl: databaseUrl() as string,
      accessLog: (line) => lines.push(line),
    });
  });
  afterAll(async () => {
    await reporting?.close();
    await t?.close();
  });

  const post = (
    body: string,
    authorization = "Basic right",
    headers: Record<string, string> = { "content-type": "application/json" },
  ) =>
    reporting.app.request(DELIVERY_REPORTS_PATH, {
      method: "POST",
      headers: { authorization, ...headers },
      body,
    });

  it("is not bound where the email adapter reads no reports, and refuses an unsigned one in dev", async () => {
    const { send } = t.profile.ports.email;
    const silent = createApp({
      profile: { ...t.profile, ports: { ...t.profile.ports, email: { send } } },
      db: t.harness.db,
      databaseUrl: databaseUrl() as string,
    });
    try {
      const response = await silent.app.request(DELIVERY_REPORTS_PATH, {
        method: "POST",
        body: "[]",
      });
      expect(response.status).toBe(404);
    } finally {
      await silent.close();
    }
    // The dev profile's mail stand-in reads the reports it signed, and nothing else.
    const unsigned = await t.app.request(DELIVERY_REPORTS_PATH, { method: "POST", body: "[]" });
    expect(unsigned.status).toBe(401);
  });

  it("refuses a report that is not the provider's or does not parse, and records one that is", async () => {
    const h = t.harness;
    const at = await h.purchaseToApproval();
    await h.drain();
    const [notice] = (
      await h.sql("system", (tx) =>
        tx.execute(
          sql`SELECT id, provider_message_id FROM notifications WHERE case_id = ${at.case.id} AND actor_id = ${h.people.approver.id} AND sent_at IS NOT NULL`,
        ),
      )
    ).rows as { id: string; provider_message_id: string }[];
    if (!notice) throw new Error("The approver was not told.");
    const report = JSON.stringify([
      {
        reference: `${h.organization.organizationId}:${notice.id}`,
        providerMessageId: notice.provider_message_id,
        failure: "bounced",
        permanent: true,
        said: "HardBounce",
        at: h.clock.now().toISOString(),
      },
    ]);
    expect((await post(report, "Basic wrong")).status).toBe(401);
    expect((await post("not json")).status).toBe(400);
    // A report OfRecord cannot check yet is answered 503, which SNS tries again, never a 4xx it discards.
    lines.length = 0;
    expect((await post(report, "Basic away")).status).toBe(503);
    // Why it was deferred is on the request's access line, not a log line of its own (B-12).
    expect(lines.map((l) => JSON.parse(l) as { note?: string })).toMatchObject([
      { note: "email.report_deferred: The provider's certificate could not be read." },
    ]);
    // A cross-site form post is not refused by the origin check: the adapter's proof stands in.
    // SNS posts its JSON as text/plain, which a form may also send, from no origin of OfRecord's.
    const taken = await post(report, "Basic right", {
      origin: "https://elsewhere.example",
      "content-type": "text/plain",
    });
    expect(taken.status).toBe(200);
    expect(await taken.json()).toEqual({ taken: 1 });
    await h.drain();
    const failures = (
      await h.sql("system", (tx) =>
        tx.execute(sql`SELECT failure FROM delivery_failures WHERE case_id = ${at.case.id}`),
      )
    ).rows;
    expect(failures).toEqual([{ failure: "bounced" }]);
  });

  it("answers 503 for a report on a notice still being sent, so the provider sends it again", async () => {
    const h = t.harness;
    const email = h.ports.email;
    const original = email.send.bind(email);
    let reached: (reference: string) => void = () => {};
    const sending = new Promise<string>((done) => {
      reached = done;
    });
    let answer: () => void = () => {};
    const gate = new Promise<void>((done) => {
      answer = done;
    });
    email.send = async (message) => {
      if (message.to[0]?.address !== h.people.approver.email) return original(message);
      reached(message.reference as string);
      await gate;
      return { providerMessageId: "m-early" };
    };
    try {
      await h.purchaseToApproval({ vendor: "Early" });
      const draining = h.drain();
      const report = JSON.stringify([
        {
          reference: await sending,
          providerMessageId: "m-early",
          failure: "bounced",
          permanent: true,
          said: "HardBounce",
          at: h.clock.now().toISOString(),
        },
      ]);
      lines.length = 0;
      expect((await post(report)).status).toBe(503);
      expect(lines.map((l) => JSON.parse(l) as { note?: string })).toMatchObject([
        { note: "email.report_deferred: A report named a notice still being sent." },
      ]);
      answer();
      await draining;
      const again = await post(report);
      expect([again.status, await again.json()]).toEqual([200, { taken: 1 }]);
    } finally {
      answer();
      email.send = original;
    }
  });

  it("records a failure the dev mail stand-in reports through the hook, once, and only one it signed", async () => {
    const h = t.harness;
    // The dev profile's own stand-in, which posts its report to this process's listener.
    const standIn = t.profile.ports.email;
    const posted: Request[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname !== DELIVERY_REPORTS_PATH) return realFetch(input, init);
      posted.push(request);
      return Response.json({ taken: 0 });
    });
    const email = h.ports.email;
    const original = email.send.bind(email);
    // The approver's address is one the stand-in bounces, reported later.
    email.send = (message) =>
      message.to[0]?.address === h.people.approver.email
        ? standIn.send({ ...message, to: [{ address: "ada@bounce.ofrecord.test" }] })
        : original(message);
    try {
      const at = await h.purchaseToApproval({ vendor: "Stand-in" });
      await h.drain();
      await expect.poll(() => posted.length, { timeout: 5000 }).toBe(1);
      const report = posted[0] as Request;
      expect(report.url).toBe(`http://127.0.0.1:${t.profile.server.port}${DELIVERY_REPORTS_PATH}`);
      const sent = (
        await h.sql("system", (tx) =>
          tx.execute(
            sql`SELECT provider_message_id FROM notifications WHERE case_id = ${at.case.id} AND actor_id = ${h.people.approver.id} AND sent_at IS NOT NULL`,
          ),
        )
      ).rows as { provider_message_id: string }[];
      expect(sent).toEqual([{ provider_message_id: expect.stringMatching(/^simulated-/) }]);
      const body = await report.text();
      const deliver = async (signature: string | null) => {
        const answered = await t.app.request(DELIVERY_REPORTS_PATH, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-ofrecord-signature": signature ?? "",
            "x-ofrecord-timestamp": report.headers.get("x-ofrecord-timestamp") ?? "",
          },
          body,
        });
        return [answered.status, await answered.json()];
      };
      const signature = report.headers.get("x-ofrecord-signature");
      expect(await deliver(signature)).toEqual([200, { taken: 1 }]);
      // SNS may deliver a report twice; the failure is recorded once.
      expect(await deliver(signature)).toEqual([200, { taken: 1 }]);
      await h.drain();
      const failures = (
        await h.sql("system", (tx) =>
          tx.execute(sql`SELECT failure FROM delivery_failures WHERE case_id = ${at.case.id}`),
        )
      ).rows;
      expect(failures).toEqual([{ failure: "bounced" }]);
      expect((await deliver("v1=00"))[0]).toBe(401);
    } finally {
      email.send = original;
      vi.restoreAllMocks();
    }
  });

  it("stamps the first time an emailed link's page opens", async () => {
    const h = t.harness;
    await h.purchaseToApproval({ vendor: "Opened" });
    await h.drain();
    const { secret, link } = await h.linkFor("approver", "approval");
    const openedAt = async () =>
      (
        (
          await h.sql("system", (tx) =>
            tx.execute(sql`SELECT opened_at FROM magic_links WHERE id = ${link.id}`),
          )
        ).rows[0] as { opened_at: string | null }
      ).opened_at;
    expect(await openedAt()).toBeNull();
    expect((await t.app.request(`/email/${secret}`)).status).toBe(200);
    const first = await openedAt();
    expect(first).toBeTruthy();
    h.clock.advance(60_000);
    await t.app.request(`/email/${secret}`);
    expect(await openedAt()).toEqual(first);
  });
});
