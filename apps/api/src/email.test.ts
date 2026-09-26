import type { OutboundEmail } from "@ofrecord/ports";
import type { ResolvedLink, Service } from "@ofrecord/service";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindEmail } from "./email.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * The emailed pages (docs/api-surface.md, Emailed pages; docs/security.md, magic links and
 * request forgery): the page a phone opens from the approver's email, the decision it posts, and
 * every way a link fails, each answered with a page.
 */
describe.skipIf(!hasDatabase())("the emailed pages", () => {
  let t: TestApp;
  let secret: string;
  let linkId: string;
  let caseId: string;
  let caseNumber: number;
  let origin: string;
  let emailed: OutboundEmail;
  let link: ResolvedLink;

  const uuid = (id: string) => {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`not an id: ${id}`);
    return id;
  };
  /** A read as the Admin, for rows no operation returns as plainly. */
  const query = async <T>(text: string) =>
    (await t.harness.sql("admin", (tx) => tx.execute(text))).rows as T[];
  /** The Decisions on one Requirement of a Case. */
  const decisions = async (id: string, requirement = "approval") =>
    query<{ channel: string; outcome: string; rationale: string | null; actor_id: string }>(
      `SELECT d.channel, d.outcome, d.rationale, d.actor_id FROM decisions d
         JOIN case_requirements cr ON cr.id = d.case_requirement_id
        WHERE d.case_id = '${uuid(id)}' AND cr.requirement_id = '${requirement}' ORDER BY d.id`,
    );
  const rejections = async (id: string, reason: string) =>
    (
      await query<{ n: string }>(
        `SELECT count(*) AS n FROM audit_events WHERE kind = 'magic_link.rejected' AND subject_id = '${uuid(id)}' AND detail->>'reason' = '${reason}'`,
      )
    )[0]?.n;

  const form = (fields: [string, string][]) => new URLSearchParams(fields).toString();
  const post = (path: string, body: string, extra: Record<string, string> = {}) =>
    t.app.request(path, {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded", ...extra },
      body,
    });
  const evidenceIdsIn = (page: string) => [
    ...new Set([...page.matchAll(/name="evidence_id" value="([^"]+)"/g)].map((m) => m[1] ?? "")),
  ];
  const messageTo = async (match: (m: OutboundEmail) => boolean) => {
    const found = (await t.harness.mailTo("approver")).filter(match).at(-1);
    if (!found) throw new Error("No message to the approver.");
    return found;
  };
  const lastTo = async (match: (m: OutboundEmail) => boolean) =>
    t.harness.linkIn(await messageTo(match));
  /** A sentence as the page writes it, with the characters HTML escapes. */
  const escaped = (text: string) =>
    text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    origin = new URL(t.profile.publicUrl).origin;
    const started = await t.harness.purchaseToApproval({ vendor: "Northwind Mail" });
    caseId = started.case.id;
    caseNumber = started.case.number;
    await t.harness.drain();
    emailed = await messageTo((m) => m.text.includes("Northwind Mail"));
    secret = t.harness.linkIn(emailed);
    const resolved = await t.service.resolveMagicLink(secret);
    if (!resolved.ok) throw new Error(`The emailed link did not open: ${resolved.reason}`);
    link = resolved.link;
    linkId = link.id;
  });
  afterAll(async () => {
    await t?.close();
  });

  it("links to the app's own origin, the one a form post must come from", () => {
    const url = /https?:\/\/\S+?\/email\/[A-Za-z0-9_-]{43}/.exec(emailed.text)?.[0];
    expect(url).toBeTruthy();
    expect(new URL(url ?? "").origin).toBe(new URL(t.profile.publicUrl).origin);
  });

  it("shows the recipient, the Case, the Evidence, and one form per Outcome, with no script", async () => {
    const response = await t.app.request(`/email/${secret}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("content-security-policy")).toContain("form-action 'self'");
    const page = await response.text();
    expect(new TextEncoder().encode(page).byteLength).toBeLessThan(20_000);
    const view = await t.service.emailLanding(link, secret);
    expect(view.recipient.whyMayAct).toBeTruthy();
    expect(page).toContain(escaped(view.recipient.whyMayAct));
    const firstOutcome = page.indexOf('name="outcome"');
    expect(page.indexOf("<h2>Evidence</h2>")).toBeGreaterThan(-1);
    expect(page.indexOf("<h2>Evidence</h2>")).toBeLessThan(firstOutcome);
    expect(page.indexOf(escaped(view.recipient.whyMayAct))).toBeLessThan(firstOutcome);
    expect(page).toContain("For Ada Approver");
    expect(page).toContain(`Purchase request, Case ${caseNumber}`);
    expect(page).toContain("Northwind Mail");
    expect(page).toMatch(/30,?000/);
    expect(page).toContain("Quote, version 1");
    expect(page).toContain("Justification, version 1");
    // The quote, the justification, and the intake form response.
    expect(evidenceIdsIn(page).length).toBeGreaterThanOrEqual(2);
    expect(page).toContain("Not Ada Approver?");

    const forms = [...page.matchAll(/<form method="post" action="([^"]+)">([\s\S]*?)<\/form>/g)];
    expect(forms.map((f) => f[1])).toEqual(Array(3).fill(`/email/${secret}/decide`));
    const byOutcome = new Map(
      forms.map((f) => [/name="outcome" value="([^"]+)"/.exec(f[2] ?? "")?.[1], f[2] ?? ""]),
    );
    expect([...byOutcome.keys()]).toEqual(["Approve", "Return", "Reject"]);
    for (const [outcome, body] of byOutcome) {
      expect(body.match(/<button[^>]*>([^<]*)<\/button>/g)).toHaveLength(1);
      expect(/<button[^>]*>([^<]*)<\/button>/.exec(body)?.[1]).toBe(outcome);
      expect(body.match(/<textarea[^>]*name="rationale"/g)).toHaveLength(1);
      expect(body.match(/name="evidence_id"/g)).toHaveLength(evidenceIdsIn(page).length);
      const required = /<textarea[^>]*\brequired\b/.test(body);
      expect(required).toBe(outcome !== "Approve");
      expect(body).toContain(required ? `Why? Required for ${outcome}.` : "Why? Optional.");
    }

    const evidenceId = new RegExp(`href="/email/${secret}/evidence/([^"]+)"`).exec(page)?.[1];
    expect(evidenceIdsIn(page)).toContain(evidenceId);
    const download = await t.app.request(`/email/${secret}/evidence/${evidenceId}`);
    expect(download.status).toBe(302);
    expect(new URL(download.headers.get("location") ?? "", origin).pathname).toMatch(
      /^\/storage\//,
    );
    const missing = await t.app.request(
      `/email/${secret}/evidence/00000000-0000-7000-8000-000000000000`,
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toMatch(/^text\/html/);
  });

  it("refuses a form post from another site with a page and records nothing", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const response = await post(
      `/email/${secret}/decide`,
      form([
        ["outcome", "Approve"],
        ...evidenceIdsIn(page).map((id) => ["evidence_id", id] as [string, string]),
      ]),
      { origin: "https://evil.example" },
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await response.text()).toContain("sent from another site, so nothing was recorded");
    expect(await decisions(caseId)).toHaveLength(0);
    expect((await t.app.request(`/email/${secret}`)).status).toBe(200);
  });

  it("refuses a Return with no reason in the engine's words and leaves the link working", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const response = await post(
      `/email/${secret}/decide`,
      form([
        ["outcome", "Return"],
        ["rationale", "  "],
        ...evidenceIdsIn(page).map((id) => ["evidence_id", id] as [string, string]),
      ]),
    );
    expect(response.status).toBe(422);
    const refused = await response.text();
    const sentence = /<p class="alert" role="alert">([^<]+)<\/p>/.exec(refused)?.[1];
    expect(sentence).toBeTruthy();
    expect(refused.match(/name="outcome"/g)).toHaveLength(3);
    expect(await decisions(caseId)).toHaveLength(0);
    expect((await t.app.request(`/email/${secret}`)).status).toBe(200);
  });

  it("answers a form with no Outcome chosen with a page and records nothing", async () => {
    const response = await post(`/email/${secret}/decide`, form([["rationale", "Fine."]]));
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await response.text()).toContain("Nothing was recorded.");
    expect(await decisions(caseId)).toHaveLength(0);
  });

  it("records the decision on channel email, uses the link once, and offers a new link after", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const evidence = evidenceIdsIn(page).map((id) => ["evidence_id", id] as [string, string]);
    const response = await post(
      `/email/${secret}/decide`,
      form([["outcome", "Approve"], ["rationale", "Within budget."], ...evidence]),
    );
    expect(response.status).toBe(200);
    const done = await response.text();
    expect(done).toContain(`<h1>Recorded: Approve on Approval for Case ${caseNumber}.</h1>`);
    expect(done).not.toContain("<button");

    expect(await decisions(caseId)).toEqual([
      {
        channel: "email",
        outcome: "Approve",
        rationale: "Within budget.",
        actor_id: t.harness.people.approver.id,
      },
    ]);
    const history = await query<{ command: string; channel: string }>(
      `SELECT command, channel FROM case_history WHERE case_id = '${uuid(caseId)}' ORDER BY sequence DESC LIMIT 1`,
    );
    expect(history).toEqual([{ command: "decide", channel: "email" }]);
    const link = await query<{ used_at: Date | null }>(
      `SELECT used_at FROM magic_links WHERE id = '${uuid(linkId)}'`,
    );
    expect(link[0]?.used_at).toBeTruthy();
    const used = await query<{ channel: string }>(
      `SELECT channel FROM audit_events WHERE kind = 'magic_link.used' AND subject_id = '${uuid(linkId)}'`,
    );
    expect(used).toEqual([{ channel: "email" }]);

    const again = await t.app.request(`/email/${secret}`);
    expect(again.status).toBe(410);
    const usedPage = await again.text();
    expect(usedPage).toContain("already used");
    expect(usedPage).not.toContain('name="outcome"');
    expect(usedPage).toContain(`action="/email/${secret}/resend"`);
    expect(usedPage).toContain("Send me a new link");

    const replay = await post(
      `/email/${secret}/decide`,
      form([["outcome", "Reject"], ["rationale", "No."], ...evidence]),
    );
    expect(replay.status).toBe(409);
    expect(await replay.text()).toContain("already used");
    expect(await decisions(caseId)).toHaveLength(1);

    const resend = await post(`/email/${secret}/resend`, "");
    expect(resend.status).toBe(202);
    expect(await resend.text()).toContain("a new link is on its way");
    const resent = await query<{ n: string }>(
      `SELECT count(*) AS n FROM notifications WHERE kind = 'resent' AND detail->>'link_id' = '${uuid(linkId)}'`,
    );
    expect(resent[0]?.n).toBe("1");
  });

  it("shows what the decision still needs before anything is posted", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Missing Vendor" });
    await t.harness.run("add-requirement", "admin", {
      project_id: t.harness.organization.projectId,
      case_id: other.case.id,
      requirement: {
        id: "contract-check",
        name: "Contract check",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { members: [t.harness.people.approver.email] },
        requires: { documents: [{ type: "quote" }] },
      },
      reason: "The buyer asked for a contract check against the quote.",
    });
    await t.harness.drain();
    const check = await lastTo((m) => m.text.includes("Contract check"));
    const resolved = await t.service.resolveMagicLink(check);
    if (!resolved.ok) throw new Error(`The check link did not open: ${resolved.reason}`);
    const view = await t.service.emailLanding(resolved.link, check);
    expect(view.requirement.missing.length).toBeGreaterThan(0);
    const page = await (await t.app.request(`/email/${check}`)).text();
    const firstForm = page.indexOf('action="/email/');
    for (const sentence of view.requirement.missing) {
      const at = page.indexOf(`<li>${escaped(sentence)}</li>`);
      expect(at).toBeGreaterThan(-1);
      if (firstForm > -1) expect(at).toBeLessThan(firstForm);
    }
    expect(page).toContain(escaped(view.recipient.whyMayAct));
  });

  it("answers a link that does not exist with a page", async () => {
    const response = await t.app.request(`/email/${"x".repeat(43)}`);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await response.text()).toContain("This link is not valid.");
    const decide = await post(`/email/${"x".repeat(43)}/decide`, form([["outcome", "Approve"]]));
    expect(decide.status).toBe(404);
    const resend = await post(`/email/${"x".repeat(43)}/resend`, "");
    expect(resend.status).toBe(202);
  });

  it("asks for the recipient's own sign-in when the Requirement needs it", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Signed Vendor" });
    await t.harness.run("add-requirement", "admin", {
      project_id: t.harness.organization.projectId,
      case_id: other.case.id,
      requirement: {
        id: "sign-off",
        name: "Sign-off",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: [t.harness.people.approver.email] },
        requireSignIn: true,
      },
      reason: "The buyer asked for a signed-in sign-off.",
    });
    await t.harness.drain();
    const signOff = await lastTo((m) => m.text.includes("Sign-off"));
    const resolved = await t.service.resolveMagicLink(signOff);
    if (!resolved.ok) throw new Error(`The sign-off link did not open: ${resolved.reason}`);
    const id = resolved.link.id;

    const anonymous = await t.app.request(`/email/${signOff}`);
    expect(anonymous.status).toBe(200);
    const asked = await anonymous.text();
    expect(asked).toContain('href="/auth/sign-in?organization=');
    expect(asked).toContain("Sign in to decide");
    expect(asked).not.toContain('name="outcome"');
    expect(await rejections(id, "sign_in_required")).toBe("1");

    const acknowledge = form([["outcome", "Acknowledge"]]);
    const noCookie = await post(`/email/${signOff}/decide`, acknowledge);
    expect(noCookie.status).toBe(403);
    expect(await noCookie.text()).toContain("Sign in to decide");
    expect(await rejections(id, "sign_in_required")).toBe("2");

    const reviewer = await t.cookieFor("reviewer");
    const someoneElse = await t.app.request(`/email/${signOff}`, {
      headers: { cookie: reviewer },
    });
    expect(someoneElse.status).toBe(200);
    const otherPage = await someoneElse.text();
    expect(otherPage).toContain(
      "You are signed in as Rowan Reviewer. This request is for Ada Approver.",
    );
    expect(otherPage).toContain('<form method="post" action="/auth/sign-out">');
    expect(otherPage).not.toContain('name="outcome"');
    expect(await rejections(id, "wrong_actor")).toBe("1");
    const wrong = await post(`/email/${signOff}/decide`, acknowledge, { cookie: reviewer });
    expect(wrong.status).toBe(403);
    expect(await wrong.text()).toContain(
      "You are signed in as Rowan Reviewer. This request is for Ada Approver.",
    );
    expect(await rejections(id, "wrong_actor")).toBe("2");

    const approver = await t.cookieFor("approver");
    const signedIn = await t.app.request(`/email/${signOff}`, { headers: { cookie: approver } });
    expect(signedIn.status).toBe(200);
    const signedInPage = await signedIn.text();
    expect(signedInPage).toContain('name="outcome" value="Acknowledge"');
    const decided = await post(
      `/email/${signOff}/decide`,
      form([
        ["outcome", "Acknowledge"],
        ...evidenceIdsIn(signedInPage).map((e) => ["evidence_id", e] as [string, string]),
      ]),
      { cookie: approver },
    );
    expect(decided.status).toBe(200);
    expect(await decided.text()).toContain("Recorded: Acknowledge on Sign-off");
    const recorded = await decisions(other.case.id, "sign-off");
    expect(recorded).toMatchObject([{ channel: "email", actor_id: t.harness.people.approver.id }]);
  });
});

/**
 * Every page the emailed routes answer with, success or failure, carries the same headers and no
 * script (docs/security.md, magic links): nothing cached, nothing framed, no Referer to other sites.
 */
describe.skipIf(!hasDatabase())("every emailed page", () => {
  let t: TestApp;
  let origin: string;
  let secret: string;
  let signOff: string;
  let evidence: [string, string][];

  const post = (path: string, body: string, extra: Record<string, string> = {}) =>
    t.app.request(path, {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded", ...extra },
      body,
    });
  const form = (fields: [string, string][]) => new URLSearchParams(fields).toString();
  const approverLink = async (match: (m: OutboundEmail) => boolean) => {
    const found = (await t.harness.mailTo("approver")).filter(match).at(-1);
    if (!found) throw new Error("No message to the approver.");
    return t.harness.linkIn(found);
  };

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    origin = new URL(t.profile.publicUrl).origin;
    await t.harness.purchaseToApproval({ vendor: "Header Vendor" });
    const other = await t.harness.purchaseToApproval({ vendor: "Header Sign-in Vendor" });
    await t.harness.run("add-requirement", "admin", {
      project_id: t.harness.organization.projectId,
      case_id: other.case.id,
      requirement: {
        id: "sign-off",
        name: "Sign-off",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: [t.harness.people.approver.email] },
        requireSignIn: true,
      },
      reason: "The buyer asked for a signed-in sign-off.",
    });
    await t.harness.drain();
    secret = await approverLink((m) => m.text.includes("Header Vendor"));
    signOff = await approverLink((m) => m.text.includes("Sign-off"));
    const page = await (await t.app.request(`/email/${secret}`)).text();
    evidence = [...page.matchAll(/name="evidence_id" value="([^"]+)"/g)].map(
      (m) => ["evidence_id", m[1] ?? ""] as [string, string],
    );
  });
  afterAll(async () => {
    await t?.close();
  });

  const failing = () => {
    const app = new Hono();
    const service = {
      resolveMagicLink: async () => {
        throw new Error("The database is down.");
      },
    } as unknown as Service;
    bindEmail(app, { db: t.harness.db, clock: t.harness.clock, service, publicUrl: origin });
    return app.request(`/email/${secret}`);
  };

  // In order: the link stays open until the Approve, and expires only at the end.
  const pages: [string, number, () => Response | Promise<Response>][] = [
    ["the landing page", 200, () => t.app.request(`/email/${secret}`)],
    ["a form with no Outcome", 400, () => post(`/email/${secret}/decide`, form([]))],
    [
      "a post from another site",
      403,
      () =>
        post(`/email/${secret}/decide`, form([["outcome", "Approve"]]), {
          origin: "https://evil.example",
        }),
    ],
    [
      "a decision that needs sign-in",
      403,
      () => post(`/email/${signOff}/decide`, form([["outcome", "Acknowledge"]])),
    ],
    ["an unknown link", 404, () => t.app.request(`/email/${"x".repeat(43)}`)],
    [
      "an unknown Evidence item",
      404,
      () => t.app.request(`/email/${secret}/evidence/00000000-0000-7000-8000-000000000000`),
    ],
    [
      "a refused decision",
      422,
      () => post(`/email/${secret}/decide`, form([["outcome", "Return"], ...evidence])),
    ],
    [
      "a recorded decision",
      200,
      () => post(`/email/${secret}/decide`, form([["outcome", "Approve"], ...evidence])),
    ],
    [
      "a post on a used link",
      409,
      () => post(`/email/${secret}/decide`, form([["outcome", "Approve"], ...evidence])),
    ],
    ["a used link", 410, () => t.app.request(`/email/${secret}`)],
    ["a resend", 202, () => post(`/email/${secret}/resend`, "")],
    [
      "an expired link",
      410,
      () => {
        t.harness.clock.advance(31 * 86_400_000);
        return t.app.request(`/email/${signOff}`);
      },
    ],
    ["a failure", 500, failing],
  ];

  it.each(pages)("answers %s with %i as a page with the same headers", async (_, status, send) => {
    const response = await send();
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
    const body = await response.text();
    expect(body).toMatch(/^<!doctype html>/);
    expect(body).not.toContain("<script");
  });
});

/**
 * Attaching a file from the emailed page (docs/api-surface.md, Emailed pages): the requester's
 * link toward the document submission shows an upload form, and a file posted there becomes
 * Evidence on channel email while the link stays usable for the decision.
 */
describe.skipIf(!hasDatabase())("attaching a file from the emailed page", () => {
  let t: TestApp;
  let origin: string;
  let secret: string;
  let caseId: string;

  const query = async <T>(text: string) =>
    (await t.harness.sql("admin", (tx) => tx.execute(text))).rows as T[];
  const uuid = (id: string) => {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`not an id: ${id}`);
    return id;
  };
  const upload = (
    fields: { file?: File; document_type_slug?: string; name?: string },
    extra: Record<string, string> = {},
  ) => {
    const body = new FormData();
    if (fields.file) body.set("file", fields.file);
    if (fields.document_type_slug) body.set("document_type_slug", fields.document_type_slug);
    if (fields.name) body.set("name", fields.name);
    return t.app.request(`/email/${secret}/evidence`, {
      method: "POST",
      headers: { origin, ...extra },
      body,
    });
  };
  const documentEvidence = () =>
    query<{ id: string; document_version_id: string; name: string; channel: string }>(
      `SELECT e.id, e.document_version_id, d.name, h.channel FROM evidence e
         JOIN case_history h ON h.id = e.history_id
         JOIN document_versions v ON v.id = e.document_version_id
         JOIN documents d ON d.id = v.document_id
        WHERE e.case_id = '${uuid(caseId)}' ORDER BY e.id`,
    );

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    origin = new URL(t.profile.publicUrl).origin;
    const purchase = await t.harness.installPurchaseRequest();
    // Started by the Admin, so the requester is asked for the documents by email.
    const started = await t.harness.run<{ case: { id: string; number: number } }>(
      "start-case",
      "admin",
      {
        project_id: purchase.projectId,
        process_id: purchase.processId,
        intake_values: {
          amount: { amount: "800", currency: "USD" },
          vendor: "Upload Mail",
          reason: "Monitors",
        },
      },
    );
    caseId = started.case.id;
    await t.harness.drain();
    const message = (await t.harness.mailTo("requester")).find((m) =>
      m.text.includes("Upload Mail"),
    );
    if (!message) throw new Error("The requester was not emailed.");
    secret = t.harness.linkIn(message);
  });
  afterAll(async () => {
    await t?.close();
  });

  it("shows the upload form above the decision, listing what is still needed", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const form =
      /<form method="post" action="([^"]+)" enctype="multipart\/form-data">([\s\S]*?)<\/form>/.exec(
        page,
      );
    expect(form?.[1]).toBe(`/email/${secret}/evidence`);
    expect(form?.[2]).toContain("Attach what is still needed: Quote, Justification.");
    expect([...(form?.[2] ?? "").matchAll(/<option value="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "quote",
      "justification",
    ]);
    expect(form?.[2]).toContain('type="file" name="file" required');
    expect(form?.[2]).toContain("File, up to 32 MB");
    expect(page.indexOf("enctype=")).toBeLessThan(page.indexOf('name="outcome"'));
    expect(page).not.toContain("<script");
  });

  it("refuses a post from another site and one with no file, attaching nothing", async () => {
    const file = new File(["Quote."], "quote.txt", { type: "text/plain" });
    const cross = await upload(
      { file, document_type_slug: "quote" },
      { origin: "https://evil.example" },
    );
    expect(cross.status).toBe(403);
    expect(await cross.text()).toContain("sent from another site");
    const none = await upload({ document_type_slug: "quote" });
    expect(none.status).toBe(400);
    const page = await none.text();
    expect(page).toContain(
      '<p class="alert" role="alert">Choose a file to attach. Nothing was attached.</p>',
    );
    expect(page).toContain('enctype="multipart/form-data"');
    expect(await documentEvidence()).toEqual([]);
  });

  it("refuses a type the Requirement does not ask for on the page itself", async () => {
    const response = await upload({
      file: new File(["Budget."], "budget.txt", { type: "text/plain" }),
      document_type_slug: "budget",
    });
    expect(response.status).toBe(422);
    const page = await response.text();
    expect(page).toContain(
      '<p class="alert" role="alert">Quote and justification does not ask for Budget.</p>',
    );
    expect(page).toContain('enctype="multipart/form-data"');
    expect(await documentEvidence()).toEqual([]);
  });

  const tooLarge =
    '<p class="alert" role="alert">The file is larger than 32 MB. Nothing was attached.</p>';

  it("answers a request over the size limit with the page and its form, attaching nothing", async () => {
    const response = await upload(
      {
        file: new File(["x"], "big.pdf", { type: "application/pdf" }),
        document_type_slug: "quote",
      },
      { "content-length": String(33 * 1024 * 1024) },
    );
    expect(response.status).toBe(413);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    const page = await response.text();
    expect(page).toContain(tooLarge);
    expect(page).toContain('enctype="multipart/form-data"');
    expect(page).toContain('name="outcome"');
    expect(await documentEvidence()).toEqual([]);
  });

  it("answers a file over the limit in a request under it with the page and its form", async () => {
    const response = await upload({
      file: new File([new Uint8Array(32 * 1024 * 1024 + 1)], "big.pdf", {
        type: "application/pdf",
      }),
      document_type_slug: "quote",
    });
    expect(response.status).toBe(413);
    const page = await response.text();
    expect(page).toContain(tooLarge);
    expect(page).toContain('enctype="multipart/form-data"');
    expect(await documentEvidence()).toEqual([]);
  });

  it("attaches the file on channel email, shows it, keeps the link, and serves its text", async () => {
    const response = await upload({
      file: new File(["Four monitors at 200 each."], "monitors.txt", { type: "text/plain" }),
      document_type_slug: "quote",
      name: "Monitor quote",
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('<p class="done" role="status">Attached Monitor quote.</p>');
    expect(page).toContain("Monitor quote, version 1");
    expect(page).not.toContain("The quote is missing.");
    expect(page).toContain("The justification is missing.");
    expect(page).toContain("Attach what is still needed: Justification.");
    const evidence = await documentEvidence();
    expect(evidence.map((e) => [e.name, e.channel])).toEqual([["Monitor quote", "email"]]);
    const link = await query<{ used_at: string | null }>(
      `SELECT used_at FROM magic_links WHERE actor_id = '${uuid(t.harness.people.requester.id)}'
         AND assignment_id IN (SELECT id FROM assignments WHERE case_id = '${uuid(caseId)}')`,
    );
    expect(link.map((l) => l.used_at)).toEqual([null]);
    const text = await t.harness.run<{ content: string }>("get-rendition", "reviewer", {
      document_version_id: evidence[0]?.document_version_id,
      kind: "text",
    });
    expect(text.content).toBe("Four monitors at 200 each.");
    // The Outcome forms are still there.
    expect(
      (await (await t.app.request(`/email/${secret}`)).text()).match(/name="outcome"/g),
    ).toBeTruthy();
  });
});
