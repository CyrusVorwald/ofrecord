import { noticeConcerns, trackRecordSentence } from "@ofrecord/engine";
import type { OutboundEmail } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import {
  COMMENT_MAX,
  EMAIL_UPLOAD_LIMIT,
  EVIDENCE_PER_CASE_MAX,
  FORM_BODY_LIMIT,
} from "@ofrecord/schemas/limits";
import { CHECK_REASON_FIELD_LABEL } from "@ofrecord/schemas/lists";
import { linkRejectionMessages, type ResolvedLink, ServiceError } from "@ofrecord/service";
import {
  bindQuote,
  escapeHtml,
  type PartyFixture,
  type Person,
  partyFixture,
  purchaseWithChecks,
  REPORTS,
  REVIEW,
  sql,
  submitReports,
  yesNoCheck,
} from "@ofrecord/service/testing";
import "@testing-library/jest-dom/vitest";
import { within } from "@testing-library/dom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { UPLOADS_AT_ONCE } from "./at-most.ts";
import { SESSION_COOKIE, WEB_CHANNEL } from "./caller.ts";
import { pagePolicy } from "./pages.ts";
import { signOutFormAction } from "./sign-out.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";
import { type Fill, type Press, pressed, screenOf, submit } from "./testing/dom.ts";

/**
 * The most an emailed page may weigh as served uncompressed, its inline stylesheet included. The
 * landing page here is about 36 KB, 28 KB of it the stylesheet, and goes out gzipped at about 8 KB;
 * the limit leaves room for a longer Case and fails a stylesheet that doubles.
 */
const PAGE_LIMIT = 48 * 1024;

/** A read as the Admin, for rows no operation returns as plainly. */
const query = async <T>(
  t: TestApp,
  statement: ReturnType<typeof sql>,
  person: "admin" | "system" = "admin",
) => (await t.harness.sql(person, (tx) => tx.execute(statement))).rows as T[];

/** The newest message to a person that matches. */
const messageTo = async (
  t: TestApp,
  match: (m: OutboundEmail) => boolean,
  person: Person = "approver",
) => {
  const found = (await t.harness.mailTo(person)).filter(match).at(-1);
  if (!found) throw new Error(`No message to the ${person}.`);
  return found;
};

/** A Content-Security-Policy as its directives, each name to its value, in any order. */
const directives = (policy: string | null) =>
  new Map(
    (policy ?? "")
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d): [string, string] => {
        const [name = "", ...value] = d.split(/\s+/);
        return [name, value.join(" ")];
      }),
  );

/**
 * Where a post that changed something sends the browser (post, redirect, get): the page it names,
 * with the one-time cookie it set; any other answer as it came.
 */
const followed = async (t: TestApp, response: Response) => {
  if (response.status !== 303) return response;
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  return t.app.request(response.headers.get("location") ?? "", {
    headers: cookie ? { cookie } : {},
  });
};

/**
 * A decision pressed on an emailed page as a browser sends it (testing/dom.ts, quality api D-13):
 * the reason typed, what `press` adds, and the button pressed; posted and followed.
 */
const decideOn = async (
  t: TestApp,
  page: string,
  button: string,
  reason = "",
  more: Press = {},
  { confirm = true }: { confirm?: boolean } = {},
) => {
  const answered = await followed(
    t,
    await submit(t, page, button, {
      ...more,
      fill: [[/^(Reason|Note)$/, reason], ...(more.fill ?? [])],
    }),
  );
  if (!confirm || answered.status !== 409) return answered;
  // A press the checks' concerns hold is confirmed once, as the person does (clarity critique,
  // decider): the harness's quotes hold no text, so the template's quote checks find concerns. The
  // suite of its own tests the hold itself.
  const held = await answered.text();
  if (!held.includes('name="concerns_seen"'))
    return new Response(held, { status: answered.status, headers: answered.headers });
  return followed(t, await submit(t, held, `${button} anyway`, {}));
};

/**
 * A decision form posted as is; held for the checks' concerns, as the harness's text-less quotes
 * leave them, confirmed once with the runs the page showed, as the person does.
 */
const postConfirmed = async (
  t: TestApp,
  path: string,
  fields: [string, string][],
  extra: Record<string, string> = {},
) => {
  const first = await t.postForm(path, fields, extra);
  if (first.status !== 409) return first;
  const page = await first.text();
  const seen = /name="concerns_seen" value="([^"]*)"/.exec(page)?.[1];
  if (seen === undefined)
    return new Response(page, { status: first.status, headers: first.headers });
  return t.postForm(path, [...fields, ["concerns_seen", seen]], extra);
};

/**
 * Two posts through one link at once, each past the link's first check and waiting on the Case
 * lock a second connection holds, so the race the service's lock decides happens every run.
 */
const raced = async (
  t: TestApp,
  caseOf: string,
  first: () => Response | Promise<Response>,
  second: () => Response | Promise<Response>,
) => {
  const release = Promise.withResolvers<void>();
  const locked = Promise.withResolvers<void>();
  const holding = t.harness.sql("admin", async (tx) => {
    await tx.execute(sql`SELECT 1 FROM cases WHERE id = ${caseOf} FOR NO KEY UPDATE`);
    locked.resolve();
    await release.promise;
  });
  await locked.promise;
  const waiting = (n: number) =>
    vi.waitFor(
      async () => {
        // As the owner, who sees every session's wait; a role sees only its own.
        const { rows } = await t.harness.db.execute(
          sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        expect(rows.length).toBeGreaterThanOrEqual(n);
      },
      { timeout: 10_000, interval: 20 },
    );
  const a = Promise.resolve(first());
  await waiting(1);
  const b = Promise.resolve(second());
  await waiting(2);
  release.resolve();
  await holding;
  return Promise.all([a, b]);
};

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

  /** The Decisions on one Requirement of a Case. */
  const decisions = async (id: string, requirement = "approval") =>
    query<{ channel: string; outcome: string; rationale: string | null; actor_id: string }>(
      t,
      sql`SELECT d.channel, d.outcome, d.rationale, d.actor_id FROM decisions d
            JOIN case_requirements cr ON cr.id = d.case_requirement_id
           WHERE d.case_id = ${id} AND cr.requirement_id = ${requirement} ORDER BY d.id`,
    );
  /** How many times a link was refused for `reason`, on its page fetched or on a form posted (D-6). */
  const rejections = async (id: string, reason: string, on: "view" | "post") =>
    (
      await query<{ n: string }>(
        t,
        sql`SELECT count(*) AS n FROM audit_events WHERE kind = 'magic_link.rejected' AND subject_id = ${id} AND detail->>'reason' = ${reason} AND detail->>'on' = ${on}`,
      )
    )[0]?.n;

  /** A button of the page's decision form pressed, with the reason typed (D-13). */
  const press = (page: string, outcome: string, rationale = "") =>
    decideOn(t, page, outcome, rationale);
  const lastTo = async (match: (m: OutboundEmail) => boolean) =>
    t.harness.linkIn(await messageTo(t, match));

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    origin = new URL(t.profile.publicUrl).origin;
    const started = await t.harness.purchaseToApproval({
      vendor: "Northwind Mail",
      item: "Mail laptops",
    });
    caseId = started.case.id;
    caseNumber = started.case.number;
    await t.harness.drain();
    emailed = await messageTo(t, (m) => m.text.includes("Mail laptops"));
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

  it("cites the evidence get-case gives the same person, and says what it says", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const view = await t.service.emailLanding(link, secret);
    const detail = await t.harness.run<{
      decision_evidence_ids: string[];
      evaluation: {
        requirements: { id: string; whyYouMayAct: string | null; reasonHelp: string }[];
      };
    }>("get-case", "approver", { project_id: link.projectId, case_id: caseId });
    expect(view.evidence.map((e) => e.id)).toEqual(detail.decision_evidence_ids);
    const approval = detail.evaluation.requirements.find((r) => r.id === "approval");
    // Why this person may act is the case page's; the emailed page keeps to what to check (O23).
    expect(page).not.toContain(escapeHtml(approval?.whyYouMayAct ?? "missing"));
    expect(page).toContain(`>${escapeHtml(approval?.reasonHelp ?? "missing")}</p>`);
  });

  it("shows the recipient, the Case, and the Evidence, and serves each file", async () => {
    const response = await t.app.request(`/email/${secret}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("content-security-policy")).toContain("form-action 'self'");
    const page = await response.text();
    // The whole page as served uncompressed, its stylesheet included, stays small for a phone.
    expect(new TextEncoder().encode(page).byteLength).toBeLessThan(PAGE_LIMIT);
    const view = await t.service.emailLanding(link, secret);
    expect(view.recipient.whyYouMayAct).toBe("You hold the Approver role in Purchasing.");
    // Why this person may act is the case page's; the emailed page keeps to what to check (O23).
    expect(page).not.toContain(escapeHtml(view.recipient.whyYouMayAct ?? ""));
    expect(page).toContain("For Ada Approver");
    expect(page).toContain(`>${escapeHtml(view.case.title)}</h1>`);
    // The item is the title, so its fact is not repeated, as on the decided page.
    expect(view.case.facts.map((f) => f.value)).not.toContain(view.case.title);
    expect(page).toContain(`Purchase request, Case ${caseNumber}. Started by Riley Requester on`);
    expect(page).toContain("Waiting on you.");
    expect(page).toContain(">30,000.00 USD<");
    expect(page).toMatch(/>Quote<\/a><p[^>]*><span>Text, \d+ bytes<\/span>/);
    expect(page).toContain(">Justification</a>");
    // The quote, the justification, and the intake form response, whose answers are the facts.
    expect(view.evidence).toHaveLength(3);
    expect(page).toContain("Not Ada Approver?");

    // Each file's link is a phone's tap target, 44 px tall, as every control on the page is.
    for (const [anchor] of page.matchAll(/<a href="[^"]*\/evidence\/[^"]*"[^>]*>/g)) {
      expect(anchor).toContain("min-h-11");
    }
    const evidenceId = new RegExp(`href="/email/${secret}/evidence/([^"]+)"`).exec(page)?.[1];
    expect(view.evidence.map((e) => e.id)).toContain(evidenceId);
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
    // Evidence of another Case the recipient can read is still not this link's to serve.
    const other = await t.harness.purchaseToApproval({ vendor: "Other Case Vendor" });
    const { decision_evidence_ids } = await t.harness.run<{ decision_evidence_ids: string[] }>(
      "get-case",
      "approver",
      { project_id: link.projectId, case_id: other.case.id },
    );
    const elsewhere = await t.app.request(`/email/${secret}/evidence/${decision_evidence_ids[0]}`);
    expect(elsewhere.status).toBe(404);
    // Showing the page records no open, since a mail scanner fetches it too; opening a file does,
    // once, on channel email (Certificate).
    const opened = await query<{ assignment_id: string | null; channel: string }>(
      t,
      sql`SELECT assignment_id, channel FROM case_opens WHERE actor_id = ${link.actor.id} AND case_id = ${link.caseId} ORDER BY opened_at, id`,
    );
    expect(opened).toEqual([{ assignment_id: null, channel: "email" }]);
  });

  it("refuses a form post from another site with a page and records nothing", async () => {
    const response = await t.postForm(`/email/${secret}/decide`, [["outcome", "Approve"]], {
      origin: "https://evil.example",
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await response.text()).toContain("This form was sent from another site.");
    expect(await decisions(caseId)).toHaveLength(0);
    expect((await t.app.request(`/email/${secret}`)).status).toBe(200);
  });

  it("refuses a Reject with only spaces for a reason in the engine's words, keeping the form and the link", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const response = await press(page, "Reject", "  ");
    expect(response.status).toBe(422);
    const refused = await response.text();
    expect(refused).toContain(">Reject on Approval needs a reason.</p>");
    expect(refused.match(/<textarea[^>]*name="rationale"/g)).toHaveLength(1);
    expect(refused.match(/name="outcome"/g)).toHaveLength(3);
    expect(await decisions(caseId)).toHaveLength(0);
    expect((await t.app.request(`/email/${secret}`)).status).toBe(200);
  });

  it("answers a form with no Outcome chosen with a page and records nothing", async () => {
    const response = await t.postForm(`/email/${secret}/decide`, [["rationale", "Fine."]]);
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await response.text()).toContain("Nothing was recorded.");
    expect(await decisions(caseId)).toHaveLength(0);
  });

  it("posts a comment on channel email, keeping the link, and keeps what was typed when it is refused", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    expect(page).toContain(`<form method="post" action="/email/${secret}/comment#comment"`);
    const comment = (body: string) => t.postForm(`/email/${secret}/comment`, [["body", body]]);
    const blank = await comment("   ");
    expect(blank.status).toBe(400);
    expect(await blank.text()).toContain(">Write a comment first.</p>");
    const long = await comment(`${"x".repeat(10_000)}y`);
    expect(long.status).toBe(400);
    const kept = await long.text();
    expect(kept).toContain(">A comment is at most 10,000 characters.</p>");
    expect(kept).toContain(`${"x".repeat(10_000)}y</textarea>`);
    const huge = await comment("x".repeat(300 * 1024));
    expect(huge.status).toBe(413);
    // Postgres text holds no NUL: refused as not valid, never a failure of the page.
    const nul = await comment("a\u0000b");
    expect(nul.status).toBe(400);
    expect(nul.headers.get("content-type")).toMatch(/^text\/html/);
    const archive = (at: Date | null) =>
      t.harness.sql("admin", (tx) =>
        tx.execute(sql`UPDATE projects SET archived_at = ${at} WHERE id = ${link.projectId}`),
      );
    await archive(t.harness.clock.now());
    const archived = await comment("Too late.");
    await archive(null);
    expect(archived.status).toBe(422);
    expect(await archived.text()).toContain("Too late.</textarea>");
    // A form sends a line break as CRLF; at the field's limit, the comment still fits.
    const half = "x".repeat(4_995);
    const lines = `${half}${"\r\n".repeat(10)}${half}`;
    expect((await comment(lines)).status).toBe(303);
    // Posted, the browser is sent to the page, so a reload shows it and posts nothing again.
    const posted = await comment("Please send the **signed** quote.");
    expect(posted.status).toBe(303);
    const at = posted.headers.get("location") ?? "";
    // What the post says rides one way, the flash, never the address (quality D-2): the page after
    // says it once, and a reload of the same address does not say it again.
    expect(at).toBe(`/email/${secret}#comment`);
    const shown = await (await followed(t, posted)).text();
    expect(shown).toContain("Comment posted");
    expect(shown).toMatch(/<strong[^>]*>signed<\/strong>/);
    const reloaded = await (await t.app.request(at)).text();
    expect(reloaded).not.toContain("Comment posted");
    expect(reloaded).toMatch(/<strong[^>]*>signed<\/strong>/);
    expect(
      await query<{ channel: string; parent_comment_id: string | null; body: string }>(
        t,
        sql`SELECT c.channel, c.parent_comment_id, (SELECT v.body FROM comment_versions v WHERE v.comment_id = c.id ORDER BY v.id DESC LIMIT 1) AS body
              FROM comments c WHERE c.case_id = ${caseId} ORDER BY c.id`,
      ),
    ).toEqual([
      { channel: "email", parent_comment_id: null, body: `${half}${"\n".repeat(10)}${half}` },
      { channel: "email", parent_comment_id: null, body: "Please send the **signed** quote." },
    ]);
    expect(
      await query<{ used_at: Date | null }>(
        t,
        sql`SELECT used_at FROM magic_links WHERE id = ${linkId}`,
      ),
    ).toEqual([{ used_at: null }]);
  });

  it("says I can't do this as a comment to whoever manages the case, keeping the link, and keeps a blank reason's form", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    expect(page).toContain(`<form method="post" action="/email/${secret}/cant#cant"`);
    const cant = (reason: string) => t.postForm(`/email/${secret}/cant`, [["reason", reason]]);
    const blank = await cant("  ");
    expect(blank.status).toBe(400);
    expect(await blank.text()).toContain('<details id="cant" open>');
    const sent = await cant("I am away\r\nuntil Monday.");
    expect(sent.status).toBe(303);
    expect(sent.headers.get("location")).toBe(`/email/${secret}#cant`);
    expect(await (await followed(t, sent)).text()).toContain(
      "was told. You are still asked until someone else is.",
    );
    const [said] = await query<{ body: string; channel: string }>(
      t,
      sql`SELECT (SELECT v.body FROM comment_versions v WHERE v.comment_id = c.id ORDER BY v.id DESC LIMIT 1) AS body, c.channel
            FROM comments c WHERE c.case_id = ${caseId} ORDER BY c.id DESC LIMIT 1`,
    );
    expect(said?.channel).toBe("email");
    expect(said?.body).toMatch(
      /^@\[[^\]]+\]\(actor:[0-9a-f-]+\) Approval: I can't do this\. I am away\nuntil Monday\.$/,
    );
    expect(
      await query<{ used_at: Date | null }>(
        t,
        sql`SELECT used_at FROM magic_links WHERE id = ${linkId}`,
      ),
    ).toEqual([{ used_at: null }]);
  });

  it("records the decision on channel email, uses the link once, and offers a new link after", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const response = await press(page, "Approve", "Within budget.");
    expect(response.status).toBe(200);
    const done = await response.text();
    expect(done).toContain(`Purchase request, Case ${caseNumber}.`);
    expect(done).toMatch(
      />Decision recorded<\/div><div[^>]*>You chose Approve on \d+ \w+ \d{4}\.</,
    );
    expect(done).toContain(">Within budget.</dd>");
    expect(done).toContain("Thank you. You can close this page.");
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
      t,
      sql`SELECT command, channel FROM case_history WHERE case_id = ${caseId} ORDER BY sequence DESC LIMIT 1`,
    );
    expect(history).toEqual([{ command: "decide", channel: "email" }]);
    // The post is the first thing the person did on the page: its open is recorded before the decision.
    const opens = await query<{ channel: string }>(
      t,
      sql`SELECT channel FROM case_opens WHERE assignment_id = ${link.assignmentId}`,
    );
    expect(opens).toEqual([{ channel: "email" }]);
    const usedAt = await query<{ used_at: Date | null }>(
      t,
      sql`SELECT used_at FROM magic_links WHERE id = ${linkId}`,
    );
    expect(usedAt[0]?.used_at).toBeTruthy();
    const used = await query<{ channel: string }>(
      t,
      sql`SELECT channel FROM audit_events WHERE kind = 'magic_link.used' AND subject_id = ${linkId}`,
    );
    expect(used).toEqual([{ channel: "email" }]);

    const again = await t.app.request(`/email/${secret}`);
    expect(again.status).toBe(410);
    const usedPage = await again.text();
    // Its recipient holds it, so it leads with the decision: which request and what they chose,
    // with no new link to ask for, since nothing waits on them (quality api D-1).
    expect(usedPage).toContain("<title>Your decision was recorded</title>");
    expect(usedPage).toContain(`Purchase request, Case ${caseNumber}.`);
    expect(usedPage).toMatch(/>You chose Approve on \d+ \w+ \d{4}\.</);
    expect(usedPage).not.toContain('name="outcome"');
    expect(usedPage).not.toContain(`action="/email/${secret}/resend"`);
    // A link scanner's HEAD is a look, as the GET is, and is audited as one (D-6).
    const viewsBefore = await rejections(linkId, "used", "view");
    const scanned = await t.app.request(`/email/${secret}`, { method: "HEAD" });
    expect(scanned.status).toBe(410);
    expect(Number(await rejections(linkId, "used", "view"))).toBe(Number(viewsBefore) + 1);
    expect(await rejections(linkId, "used", "post")).toBe("0");

    const replay = await t.postForm(`/email/${secret}/decide`, [
      ["outcome", "Reject"],
      ["rationale", "No."],
    ]);
    expect(replay.status).toBe(409);
    expect(await replay.text()).toContain("<title>Your decision was recorded</title>");
    expect(await decisions(caseId)).toHaveLength(1);

    const resend = await t.postForm(`/email/${secret}/resend`);
    expect(resend.status).toBe(202);
    expect(await resend.text()).toContain("a new link is on its way");
    const resent = await query<{ n: string }>(
      t,
      sql`SELECT count(*) AS n FROM notifications WHERE kind = 'resent' AND detail->>'link_id' = ${linkId}`,
      // As the System Actor, since a notice is its recipient's alone (ADR 0012).
      "system",
    );
    expect(resent[0]?.n).toBe("1");
  });

  it("records no decision on evidence added after the page opened, showing the page again with it", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Late Vendor" });
    await t.harness.drain();
    const late = await lastTo((m) => m.text.includes("Late Vendor"));
    const page = await (await t.app.request(`/email/${late}`)).text();
    const added = await t.harness.seedDocument({
      name: "Late quote",
      typeSlug: "quote",
      projectId: t.harness.organization.projectId,
      by: "approver",
    });
    await t.harness.run("add-evidence", "approver", {
      project_id: t.harness.organization.projectId,
      case_id: other.case.id,
      kind: "document",
      document_version_id: added.versionIds[0],
      requirement_id: "approval",
    });
    const response = await press(page, "Approve", "Within budget.");
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("Late quote");
    expect(await decisions(other.case.id)).toEqual([]);
  });

  /** Copies of the Case's quote, each its own Document, until the Case holds the most it may. */
  const fillToMost = (caseId: string) =>
    t.harness.sql("system", async (tx) => {
      await tx.execute(sql`CREATE TEMP TABLE copies ON COMMIT DROP AS
        SELECT n, gen_random_uuid() AS doc, gen_random_uuid() AS ver, e.id AS evidence_id,
               e.document_id AS doc_id, e.document_version_id AS ver_id
          FROM generate_series(1, ${EVIDENCE_PER_CASE_MAX} - (SELECT count(*)::int FROM evidence WHERE case_id = ${caseId})) n,
               (SELECT * FROM evidence WHERE case_id = ${caseId} AND kind = 'document' LIMIT 1) e`);
      await tx.execute(sql`INSERT INTO documents SELECT (jsonb_populate_record(NULL::documents, to_jsonb(d)
          || jsonb_build_object('id', c.doc, 'name', d.name || ' ' || c.n, 'current_version_id', NULL))).*
        FROM documents d JOIN copies c ON d.id = c.doc_id`);
      await tx.execute(sql`INSERT INTO document_versions SELECT (jsonb_populate_record(NULL::document_versions,
          to_jsonb(v) || jsonb_build_object('id', c.ver, 'document_id', c.doc))).*
        FROM document_versions v JOIN copies c ON v.id = c.ver_id`);
      await tx.execute(
        sql`UPDATE documents d SET current_version_id = c.ver FROM copies c WHERE d.id = c.doc`,
      );
      await tx.execute(sql`INSERT INTO evidence SELECT (jsonb_populate_record(NULL::evidence, to_jsonb(e)
          || jsonb_build_object('id', gen_random_uuid(), 'document_id', c.doc, 'document_version_id', c.ver))).*
        FROM evidence e JOIN copies c ON e.id = c.evidence_id`);
    });

  it("records a decision citing the most evidence a case holds, with a long reason, past 64 KB (runtime R5-1)", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Full Vendor" });
    await t.harness.drain();
    const full = await lastTo((m) => m.text.includes("Full Vendor"));
    await fillToMost(other.case.id);
    const page = await (await t.app.request(`/email/${full}`)).text();
    const cited = [...page.matchAll(/name="evidence_id" value="([^"]+)"/g)].map((m) => m[1]);
    expect(cited).toHaveLength(EVIDENCE_PER_CASE_MAX);
    // 1,000 ids are 49 KB form-encoded; a reason of 5,000 accented letters is 30 KB more.
    const reason = `Checked every item. ${"é".repeat(5000)}`;
    const posted = new URLSearchParams([
      ...cited.map((id): [string, string] => ["evidence_id", id ?? ""]),
      ["rationale", reason],
    ]).toString();
    expect(posted.length).toBeGreaterThan(FORM_BODY_LIMIT);
    const response = await press(page, "Approve", reason);
    expect(response.status).toBe(200);
    const [decided] = await query<{ n: number }>(
      t,
      sql`SELECT cardinality(d.evidence_ids) AS n FROM decisions d
            JOIN case_requirements cr ON cr.id = d.case_requirement_id
           WHERE d.case_id = ${other.case.id} AND cr.requirement_id = 'approval'`,
    );
    expect(decided?.n).toBe(EVIDENCE_PER_CASE_MAX);
  });

  it("records a multipart decision citing the most evidence a case holds, as a page that takes a file posts it with none chosen", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Full Multipart Vendor" });
    await t.harness.drain();
    const full = await lastTo((m) => m.text.includes("Full Multipart Vendor"));
    await fillToMost(other.case.id);
    const page = await (await t.app.request(`/email/${full}`)).text();
    // A page that takes a file posts its form multipart, the empty file part a browser sends for a
    // field with no file chosen among its parts.
    const sent = pressed(page, "Approve", {
      fill: [[/^Reason$/, "Checked every item."]],
      edit: (entries) => [
        ...entries,
        ["file", new File([], "", { type: "application/octet-stream" })],
      ],
    });
    expect(sent.body).toBeInstanceOf(FormData);
    expect([...(sent.body as FormData).getAll("evidence_id")]).toHaveLength(EVIDENCE_PER_CASE_MAX);
    const held = await t.app.request(sent.action, {
      method: "POST",
      headers: { origin: new URL(t.profile.publicUrl).origin, ...sent.headers },
      body: sent.body,
    });
    // The template's quote checks find concerns on the harness's quotes: confirmed once.
    expect(held.status).toBe(409);
    const response = await submit(t, await held.text(), "Approve anyway", {});
    expect(response.status).toBe(303);
    const [decided] = await query<{ n: number }>(
      t,
      sql`SELECT cardinality(d.evidence_ids) AS n FROM decisions d
            JOIN case_requirements cr ON cr.id = d.case_requirement_id
           WHERE d.case_id = ${other.case.id} AND cr.requirement_id = 'approval'`,
    );
    expect(decided?.n).toBe(EVIDENCE_PER_CASE_MAX);
  });

  it("records the Outcome whose button was pressed, with the reason typed", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Returned Vendor" });
    await t.harness.drain();
    const returned = await lastTo((m) => m.text.includes("Returned Vendor"));
    const page = await (await t.app.request(`/email/${returned}`)).text();
    const response = await press(page, "Return", "Needs a second quote.");
    expect(response.status).toBe(200);
    const done = await response.text();
    expect(done).toMatch(/>You chose Return on \d+ \w+ \d{4}\.</);
    // What happens next: the returned submission waits on its requester again, and its sentence
    // carries the reason, so the page says it once.
    expect(done).toContain(">What happens next</h2>");
    expect(done.split("Needs a second quote.")).toHaveLength(2);
    expect(await decisions(other.case.id)).toEqual([
      {
        channel: "email",
        outcome: "Return",
        rationale: "Needs a second quote.",
        actor_id: t.harness.people.approver.id,
      },
    ]);
  });

  it("shows a reason that only happens to occur in a sentence of what happens next", async () => {
    // Quality service J-5: the page asked whether the text of what happens next contained the
    // reason, so a reason that is a word of the engine's own sentences was left out.
    await t.harness.submittedPurchase({ vendor: "Waiting Word Vendor" });
    await t.harness.drain();
    const review = t.harness.linkIn(
      await messageTo(t, (m) => m.text.includes("Waiting Word Vendor"), "reviewer"),
    );
    const page = await (await t.app.request(`/email/${review}`)).text();
    const done = await (await press(page, "Approve", "Waiting")).text();
    expect(done).toContain(">Waiting on you.");
    expect(done).toContain(">Reason</dt>");
    expect(done).toContain(">Waiting</dd>");
  });

  it("sends a press that lost to the same person's own press to the page after, which names the decision", async () => {
    // A page case, not the purchase flow's: the lighter Sign-off (D-18).
    const other = await t.harness.emailedApproval("Double Press Vendor");
    const twice = other.secret;
    const approve = () => t.postForm(`/email/${twice}/decide`, [["outcome", "Approve"]]);
    const [won, lost] = await raced(t, other.case.id, approve, approve);
    expect(await decisions(other.case.id)).toHaveLength(1);
    for (const answer of [won, lost]) {
      expect(answer.status).toBe(303);
      expect(answer.headers.get("location")).toBe(`/email/${twice}/decided`);
    }
    // The losing press is the one a browser shows; it kept the page after too, so that page is
    // shown in full, the decision recorded through the link whichever press won.
    const after = await followed(t, lost);
    expect(after.status).toBe(200);
    const decided = await after.text();
    expect(decided).toContain("Decision recorded");
    expect(decided).not.toMatch(/Nothing was recorded|was not recorded/);
    // Without that flash, as another browser asks, the page after sends it to the used link's page.
    const elsewhere = await t.app.request(lost.headers.get("location") ?? "");
    expect(elsewhere.status).toBe(303);
    const shown = await (await t.app.request(elsewhere.headers.get("location") ?? "")).text();
    expect(shown).toContain("<title>Your decision was recorded</title>");
    expect(shown).toMatch(/>You chose Approve on \d+ \w+ \d{4}\.</);
    expect(shown).not.toMatch(/Nothing was recorded|was not recorded/);
  });

  it("names on each used link the Decision recorded through it, not an earlier one", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Twice Decided Vendor" });
    await t.harness.drain();
    const first = await lastTo((m) => m.text.includes("Twice Decided Vendor"));
    await press(await (await t.app.request(`/email/${first}`)).text(), "Return", "Again.");
    t.harness.clock.advance(60_000);
    await t.harness.decide("requester", other.case.id, "documents", "Submit");
    await t.harness.decide("reviewer", other.case.id, "budget", "Approve");
    await t.harness.decide("reviewer", other.case.id, "legal", "Approve");
    await t.harness.drain();
    const second = await lastTo((m) => m.text.includes("Twice Decided Vendor"));
    expect(second).not.toBe(first);
    await press(await (await t.app.request(`/email/${second}`)).text(), "Approve", "Fine.");
    expect(await (await t.app.request(`/email/${first}`)).text()).toMatch(/>You chose Return on /);
    expect(await (await t.app.request(`/email/${second}`)).text()).toMatch(
      />You chose Approve on /,
    );
  });

  it("says the decision was recorded when the page after it cannot be shown", async () => {
    // A page case, not the purchase flow's: the lighter Sign-off (D-18).
    const other = await t.harness.emailedApproval("Unshown Vendor");
    const unshown = other.secret;
    const page = await (await t.app.request(`/email/${unshown}`)).text();
    vi.spyOn(t.service, "emailUsedLink").mockResolvedValueOnce(undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await press(page, "Approve", "Fine.");
    expect(response.status).toBe(200);
    expect(screenOf(await response.text()).getByText("This page could not be shown.")).toBeTruthy();
    expect(await decisions(other.case.id)).toMatchObject([
      { channel: "email", outcome: "Approve" },
    ]);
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
    expect(firstForm).toBeGreaterThan(-1);
    // Each in the conditions under what is asked, said once, before the Evidence and every form.
    for (const sentence of view.requirement.missing) {
      const at = page.indexOf(`${escapeHtml(sentence)}</p></li>`);
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(page.indexOf(">Evidence</h2>"));
      expect(at).toBeLessThan(firstForm);
    }
    expect(page).not.toContain(escapeHtml(view.recipient.whyYouMayAct ?? ""));
  });

  it("answers a link that does not exist with a page", async () => {
    const response = await t.app.request(`/email/${"x".repeat(43)}`);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await response.text()).toContain(">This link is not valid</h1>");
    const decide = await t.postForm(`/email/${"x".repeat(43)}/decide`, [["outcome", "Approve"]]);
    expect(decide.status).toBe(404);
    const resend = await t.postForm(`/email/${"x".repeat(43)}/resend`);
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
    // The plain landing page posts only to the app.
    expect(anonymous.headers.get("content-security-policy")).toBe(pagePolicy);
    const asked = await anonymous.text();
    expect(asked).toContain('href="/auth/sign-in?organization=');
    expect(asked).toContain("Sign in to decide");
    expect(asked).not.toContain('name="outcome"');
    expect(await rejections(id, "sign_in_required", "view")).toBe("1");
    // The sign-in wall is not an open of the Assignment.
    expect(
      await query(
        t,
        sql`SELECT id FROM case_opens WHERE assignment_id = ${resolved.link.assignmentId}`,
      ),
    ).toEqual([]);

    const acknowledge: [string, string][] = [["outcome", "Acknowledge"]];
    const noCookie = await t.postForm(`/email/${signOff}/decide`, acknowledge);
    expect(noCookie.status).toBe(403);
    expect(await noCookie.text()).toContain("Sign in to decide");
    expect(await rejections(id, "sign_in_required", "post")).toBe("1");

    const reviewer = await t.cookieFor("reviewer");
    // Where the sign-out form may post, read by the app first, so exactly one policy is right (D-15):
    // the plain page's, its form-action the app's own and the provider's origin, once known.
    const target = await t.signOutTarget.read();
    const signingOut = directives(pagePolicy);
    signingOut.delete("form-action");
    const formAction = signOutFormAction(target);
    if (formAction) signingOut.set("form-action", formAction.replace(/^form-action /, ""));
    const someoneElse = await t.app.request(`/email/${signOff}`, {
      headers: { cookie: reviewer },
    });
    expect(someoneElse.status).toBe(200);
    const otherPage = await someoneElse.text();
    expect(otherPage).toContain(
      "You are signed in as Rowan Reviewer. This link is for Ada Approver.",
    );
    expect(otherPage).toContain('<form method="post" action="/auth/sign-out"');
    // With the sign-out form, the post may leave for the identity provider's origin as well: the
    // rest of the policy and every page header as before.
    expect(directives(someoneElse.headers.get("content-security-policy"))).toEqual(signingOut);
    expect(someoneElse.headers.get("cache-control")).toBe("no-store");
    expect(someoneElse.headers.get("x-robots-tag")).toBe("noindex");
    expect(otherPage).not.toContain('name="outcome"');
    expect(await rejections(id, "wrong_actor", "view")).toBe("1");
    const wrong = await t.postForm(`/email/${signOff}/decide`, acknowledge, { cookie: reviewer });
    expect(wrong.status).toBe(403);
    expect(directives(wrong.headers.get("content-security-policy"))).toEqual(signingOut);
    expect(await wrong.text()).toContain(
      "You are signed in as Rowan Reviewer. This link is for Ada Approver.",
    );
    expect(await rejections(id, "wrong_actor", "post")).toBe("1");

    const approver = await t.cookieFor("approver");
    const signedIn = await t.app.request(`/email/${signOff}`, { headers: { cookie: approver } });
    expect(signedIn.status).toBe(200);
    const signedInPage = await signedIn.text();
    expect(signedInPage).toContain('name="outcome" value="Acknowledge"');
    const posted = await postConfirmed(
      t,
      `/email/${signOff}/decide`,
      [["outcome", "Acknowledge"]],
      {
        cookie: approver,
      },
    );
    expect(posted.status).toBe(303);
    const decided = await followed(t, posted);
    expect(decided.status).toBe(200);
    expect(await decided.text()).toMatch(/>You chose Acknowledge on \d+ \w+ \d{4}\.</);
    const recorded = await decisions(other.case.id, "sign-off");
    expect(recorded).toMatchObject([{ channel: "email", actor_id: t.harness.people.approver.id }]);
  });
  it("answers a busy database with a page to try again shortly, and keeps a refusal's status (D-7)", async () => {
    const resolve = vi.spyOn(t.service, "resolveMagicLink");
    resolve.mockRejectedValueOnce(
      Object.assign(new Error("Failed query"), { cause: { code: "55P03" } }),
    );
    const busy = await t.app.request(`/email/${secret}`);
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("1");
    expect(busy.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await busy.text()).toContain("Nothing was recorded. Try again in a moment.");

    // A 503 whose wait is not known sends none: OfRecord does not guess one.
    resolve.mockRejectedValueOnce(new ServiceError("unavailable", "The source is away."));
    const away = await t.app.request(`/email/${secret}`);
    expect(away.status).toBe(503);
    expect(away.headers.get("retry-after")).toBeNull();

    resolve.mockRejectedValueOnce(new ServiceError("invalid", "That form is not this page's."));
    const refused = await t.app.request(`/email/${secret}`);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("That form is not this page&#39;s.");

    // Covering: a fault is logged once, with its stack, and its words never reach the page.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      resolve.mockRejectedValueOnce(new Error("internal detail"));
      const failed = await t.app.request(`/email/${secret}`);
      expect(failed.status).toBe(500);
      expect(await failed.text()).not.toContain("internal detail");
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0]?.[1]).toBeInstanceOf(Error);
    } finally {
      log.mockRestore();
      resolve.mockRestore();
    }
  });
  it("records a reason as long as a comment, in any script, and counts each line break once (D-3)", async () => {
    const reasons = ["中".repeat(COMMENT_MAX), `${"x\r\n".repeat(COMMENT_MAX / 2 - 1)}xy`];
    for (const [i, reason] of reasons.entries()) {
      const other = await t.harness.emailedApproval(`Long Reason ${i}`);
      const page = await (await t.app.request(`/email/${other.secret}`)).text();
      const decided = await press(page, "Reject", reason);
      expect(decided.status).toBe(200);
      const typed = reason.replace(/\r\n/g, "\n");
      expect(typed).toHaveLength(COMMENT_MAX);
      expect(await decisions(other.case.id)).toMatchObject([
        { outcome: "Reject", rationale: typed },
      ]);
    }
  });
  it("opens the case for its recipient signed in once the ask closed, and tells anyone else it closed (D-17)", async () => {
    // A page case, not the purchase flow's: the lighter Sign-off (D-18).
    const other = await t.harness.emailedApproval("Closed Vendor");
    const closing = other.secret;
    // Decided in the app: the emailed link's ask is no longer open.
    await t.harness.decide("approver", other.case.id, "approval", "Reject", {
      rationale: "Not this quarter.",
    });
    await t.harness.drain();
    const slug = (
      await query<{ slug: string }>(
        t,
        sql`SELECT slug FROM projects WHERE id = ${t.harness.organization.projectId}`,
      )
    )[0]?.slug;
    const at = `/projects/${slug}/cases/${other.case.id}?requirement=approval`;

    const signedIn = await t.app.request(`/email/${closing}`, {
      headers: { cookie: await t.cookieFor("approver") },
    });
    expect(signedIn.status).toBe(303);
    expect(signedIn.headers.get("location")).toBe(at);

    for (const cookie of [undefined, await t.cookieFor("reviewer")]) {
      const page = await t.app.request(`/email/${closing}`, cookie ? { headers: { cookie } } : {});
      expect(page.status).toBe(410);
      const text = await page.text();
      expect(text).toContain("Nothing waits on you here.");
      expect(text).toContain("Sign in to see the case");
      // Sign-in returns to the link, which opens the case for its recipient: no case named here.
      expect(text).toContain(escapeHtml(`return_to=${encodeURIComponent(`/email/${closing}`)}`));
      expect(text).not.toContain(other.case.id);
      expect(text).not.toContain("login_hint");
      // No new link for an ask that is gone, and no one named to whoever holds the link.
      expect(text).not.toContain("Send me a new link");
      expect(text).not.toContain("Not this quarter.");
      expect(text).not.toContain(t.harness.people.approver.displayName);
    }
    // Past the link's 30 days the ask is still closed, not expired: no new link, the case for its
    // recipient (S5). Last in its file's first block, since the clock does not go back.
    t.harness.clock.advance(31 * 86_400_000);
    // A session of today's, since the one made 31 days ago has ended.
    const today = await t.harness.service.signIn({
      organizationSlug: t.harness.slug,
      claims: { issuer: "https://idp.test", subject: "approver" },
    });
    const fresh = await t.service.sessions.create({
      signedIn: today,
      idToken: "id-token-approver",
      channel: WEB_CHANNEL,
    });
    const late = await t.app.request(`/email/${closing}`, {
      headers: { cookie: `${SESSION_COOKIE}=${fresh.token}` },
    });
    expect(late.status).toBe(303);
    expect(late.headers.get("location")).toBe(at);
    const stranger = await (await t.app.request(`/email/${closing}`)).text();
    expect(stranger).toContain("Nothing waits on you here.");
    expect(stranger).not.toContain("Send me a new link");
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

  const approverLink = async (match: (m: OutboundEmail) => boolean) =>
    t.harness.linkIn(await messageTo(t, match));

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
  });
  afterAll(async () => {
    await t?.close();
  });

  const failing = () => {
    vi.spyOn(t.service, "resolveMagicLink").mockRejectedValueOnce(
      new Error("The database is down."),
    );
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    return t.app.request(`/email/${secret}`);
  };
  const upload = (link: string) => {
    const body = new FormData();
    body.set("file", new File(["A quote."], "quote.txt", { type: "text/plain" }));
    return t.app.request(`/email/${link}/evidence`, { method: "POST", headers: { origin }, body });
  };

  // In order: the link stays open until the Approve, and expires only at the end.
  const pages: [string, number, () => Response | Promise<Response>][] = [
    ["the landing page", 200, () => t.app.request(`/email/${secret}`)],
    ["a form with no Outcome", 400, () => t.postForm(`/email/${secret}/decide`, [])],
    [
      "a post from another site",
      403,
      () =>
        t.postForm(`/email/${secret}/decide`, [["outcome", "Approve"]], {
          origin: "https://evil.example",
        }),
    ],
    [
      "a decision that needs sign-in",
      403,
      () => t.postForm(`/email/${signOff}/decide`, [["outcome", "Acknowledge"]]),
    ],
    [
      "a comment that needs sign-in",
      403,
      () => t.postForm(`/email/${signOff}/comment`, [["body", "Signed?"]]),
    ],
    ["an upload that needs sign-in", 403, () => upload(signOff)],
    ["an unknown link", 404, () => t.app.request(`/email/${"x".repeat(43)}`)],
    [
      "an unknown Evidence item",
      404,
      () => t.app.request(`/email/${secret}/evidence/00000000-0000-7000-8000-000000000000`),
    ],
    [
      "a refused decision",
      422,
      () => t.postForm(`/email/${secret}/decide`, [["outcome", "Return"]]),
    ],
    [
      "a recorded decision, the page it redirects to",
      200,
      async () =>
        followed(t, await postConfirmed(t, `/email/${secret}/decide`, [["outcome", "Approve"]])),
    ],
    [
      "a post on a used link",
      409,
      () => t.postForm(`/email/${secret}/decide`, [["outcome", "Approve"]]),
    ],
    ["an upload on a used link", 409, () => upload(secret)],
    ["a used link", 410, () => t.app.request(`/email/${secret}`)],
    ["a resend", 202, () => t.postForm(`/email/${secret}/resend`)],
    [
      "an expired link",
      410,
      () => {
        t.harness.clock.advance(31 * 86_400_000);
        return t.app.request(`/email/${signOff}`);
      },
    ],
    [
      "a comment on an expired link",
      410,
      () => t.postForm(`/email/${signOff}/comment`, [["body", "Late."]]),
    ],
    ["a failure", 500, failing],
  ];

  it("sends the redirect after a post with the pages' headers", async () => {
    const response = await t.postForm(`/email/${secret}/comment`, [["body", "Headers?"]]);
    expect(response.status).toBe(303);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      location: `/email/${secret}#comment`,
      "cache-control": "no-store",
      "content-security-policy": pagePolicy,
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    });
  });

  it("answers every emailed page, in order, as a page with the same headers", async () => {
    for (const [name, status, send] of pages) {
      const response = await send();
      expect(response.status, name).toBe(status);
      expect(response.headers.get("content-type"), name).toMatch(/^text\/html/);
      expect(response.headers.get("cache-control"), name).toBe("no-store");
      expect(response.headers.get("content-security-policy"), name).toContain(
        "frame-ancestors 'none'",
      );
      expect(response.headers.get("x-content-type-options"), name).toBe("nosniff");
      expect(response.headers.get("referrer-policy"), name).toBe("same-origin");
      const body = await response.text();
      expect(body, name).toMatch(/^<!doctype html>/);
      expect(body, name).not.toContain("<script");
    }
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
      t,
      sql`SELECT e.id, e.document_version_id, d.name, h.channel FROM evidence e
            JOIN case_history h ON h.id = e.history_id
            JOIN document_versions v ON v.id = e.document_version_id
            JOIN documents d ON d.id = v.document_id
           WHERE e.case_id = ${caseId} AND h.channel = 'email' ORDER BY e.id`,
    );

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    origin = new URL(t.profile.publicUrl).origin;
    // Returned to the requester who started it, so they are asked for the documents by email.
    const started = await t.harness.purchaseToApproval({ vendor: "Upload Mail" });
    caseId = started.case.id;
    await t.harness.decide("approver", caseId, "approval", "Return", {
      rationale: "We need a second quote.",
    });
    await t.harness.drain();
    secret = t.harness.linkIn(await messageTo(t, (m) => m.text.includes("returned"), "requester"));
  });
  afterAll(async () => {
    await t?.close();
  });

  it("still says nothing was added when a file post loses to a decision through the same link", async () => {
    // A file post adds in more than one transaction, so the race is the service's answer, as its
    // link check gives it under the lock to a post that lost (magic-links.ts, rejected).
    const lost = new ServiceError("conflict", linkRejectionMessages.used, {
      link_rejection: "used",
    });
    vi.spyOn(t.service, "emailAddEvidence").mockRejectedValueOnce(lost);
    const file = new File(["A second quote."], "quote.txt", { type: "text/plain" });
    const refused = await upload({ file, document_type_slug: "quote" });
    expect(refused.status).toBe(409);
    const said = await refused.text();
    expect(said).toContain(`<title>${linkRejectionMessages.used}</title>`);
    expect(said).toContain("Nothing was added.");
  });

  it("says nothing was added when the link is refused while the file is stored (D-1)", async () => {
    // The file is stored before the rest of the post is read, under the link's check, which a
    // press that won the race through the same link refuses (magic-links.ts, rejected).
    const lost = new ServiceError("conflict", linkRejectionMessages.used, {
      link_rejection: "used",
    });
    vi.spyOn(t.service, "emailStageFile").mockRejectedValueOnce(lost);
    const before = await documentEvidence();
    const file = new File(["A late quote."], "quote.txt", { type: "text/plain" });
    const refused = await upload({ file, document_type_slug: "quote" });
    expect(refused.status).toBe(409);
    const said = await refused.text();
    expect(said).toContain(`<title>${linkRejectionMessages.used}</title>`);
    expect(said).toContain("Nothing was added.");
    expect(await documentEvidence()).toEqual(before);
  });

  it("reads only a few posts with files at once, and asks the next to try again shortly (D-9)", async () => {
    let release = () => {};
    const held = new Promise<never>((_, reject) => {
      release = () => reject(new ServiceError("invalid", "Held for the test."));
    });
    const add = vi.spyOn(t.service, "emailAddEvidence").mockImplementation(() => held);
    try {
      const file = () => new File(["A quote."], "quote.txt", { type: "text/plain" });
      const running = Array.from({ length: UPLOADS_AT_ONCE }, () =>
        upload({ file: file(), document_type_slug: "quote" }),
      );
      await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(UPLOADS_AT_ONCE));
      const fifth = await upload({ file: file(), document_type_slug: "quote" });
      expect(fifth.status).toBe(503);
      // A cap on how many run at once knows no wait, so it sends no Retry-After.
      expect(fifth.headers.get("retry-after")).toBeNull();
      // Said as the file form says it, since a file post records no decision.
      expect(await fifth.text()).toContain("Nothing was added. Try again in a moment.");
      expect(add).toHaveBeenCalledTimes(UPLOADS_AT_ONCE);
      release();
      for (const answered of await Promise.all(running)) expect(answered.status).toBe(400);
      // Each slot is given back, whatever the post's answer.
      add.mockRejectedValueOnce(new ServiceError("invalid", "Once more."));
      expect((await upload({ file: file(), document_type_slug: "quote" })).status).toBe(400);
    } finally {
      add.mockRestore();
    }
  });

  it("offers the Requirement's own types in the file card, saying what each file replaces", async () => {
    // What needs the real Case; the card's markup and its place are pages.test.ts's (D-16).
    const shown = screenOf(await (await t.app.request(`/email/${secret}`)).text());
    const type = shown.getByLabelText("What is it?");
    expect(
      within(type)
        .getAllByRole("option")
        .map((o) => o.getAttribute("value"))
        .filter(Boolean),
    ).toEqual(["quote", "justification"]);
    expect(shown.getByText("Any quote added becomes a new version of Quote.")).toBeTruthy();
    expect(
      shown.getByText("Any justification added becomes a new version of Justification."),
    ).toBeTruthy();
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
    // Said at the file, as a participant's refusal is, with the file field naming it.
    expect(screenOf(page).getByLabelText(/, up to /)).toHaveAccessibleDescription(
      "Choose a file to add.",
    );
    expect(await documentEvidence()).toEqual([]);
  });

  it("refuses a type the Requirement does not ask for on the page itself", async () => {
    const response = await upload({
      file: new File(["Budget."], "budget.txt", { type: "text/plain" }),
      document_type_slug: "budget",
    });
    expect(response.status).toBe(422);
    const page = await response.text();
    expect(page).toContain(">Quote asks for no budget.</p>");
    expect(page).toContain('enctype="multipart/form-data"');
    expect(await documentEvidence()).toEqual([]);
  });

  const tooLarge = ">Choose a file up to 32 MB.</p>";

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
    });
    expect(response.status).toBe(303);
    // The page opens at the file card, where "File added" shows, however long the page above it is.
    expect(response.headers.get("location")).toBe(`/email/${secret}#upload`);
    const page = await (await followed(t, response)).text();
    // A new version of the quote the case already had, which keeps its name.
    expect(page).toMatch(/id="upload"[^>]*>[^<]*<div[^>]*role="status">[\s\S]*?>File added<\/div>/);
    expect(page).toContain("Version 2, replaces version 1");
    const evidence = await documentEvidence();
    expect(evidence.map((e) => [e.name, e.channel])).toEqual([["Quote", "email"]]);
    const link = await query<{ used_at: string | null }>(
      t,
      sql`SELECT used_at FROM magic_links WHERE actor_id = ${t.harness.people.requester.id}
            AND assignment_id IN (SELECT id FROM assignments WHERE case_id = ${caseId})`,
    );
    expect(link.map((l) => l.used_at)).toEqual([null]);
    const text = await t.harness.run<{ content: string }>("get-rendition", "reviewer", {
      document_version_id: evidence[0]?.document_version_id,
      kind: "text",
    });
    expect(text.content).toBe("Four monitors at 200 each.");
    // The decision form is still there.
    expect(
      (await (await t.app.request(`/email/${secret}`)).text()).match(/name="outcome"/g),
    ).toBeTruthy();
  });

  it("keeps what was typed in the decision's fields when Add file is pressed", async () => {
    const body = new FormData();
    body.set("file", new File(["A typed quote."], "typed.txt", { type: "text/plain" }));
    body.set("document_type_slug", "quote");
    body.set("rationale", "Kept across Add file.");
    const response = await t.app.request(`/email/${secret}/evidence`, {
      method: "POST",
      headers: { origin },
      body,
    });
    expect(response.status).toBe(303);
    const page = await (await followed(t, response)).text();
    expect(page).toContain(">File added</div>");
    expect(page).toContain(">Kept across Add file.</textarea>");
    // Shown once: the page read again has neither.
    const again = await (await t.app.request(`/email/${secret}`)).text();
    expect(again).not.toContain(">File added</div>");
    expect(again).not.toContain("Kept across Add file.");
  });

  it("keeps a long reason across Add file, past what a cookie holds (D-2, covering)", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const reason = "Kept, ".repeat(1_000).slice(0, 5_000);
    const response = await submit(t, page, "Add file", {
      fill: [
        [/^(Reason|Note)$/, reason],
        ["What is it?", "Quote"],
        [/, up to /, new File(["A long-reasoned quote."], "long.txt", { type: "text/plain" })],
      ],
    });
    // Too long for the one-time cookie, so the answer is the page itself, not a redirect to it.
    expect(response.status).toBe(200);
    const after = screenOf(await response.text());
    expect(after.getByText("File added")).toBeTruthy();
    expect(after.getByLabelText(/^(Reason|Note)$/)).toHaveValue(reason);
  });

  /**
   * A press of `outcome` as the page's form sends it (D-13), the reason typed and `file` chosen in
   * the file card; on a page with no card, added by hand, as no browser could. `change` edits the
   * Evidence the page said it showed, as a stale page would.
   */
  const pressWith = (
    page: string,
    outcome: string,
    file: File | undefined,
    change: (shown: string[]) => string[] = (shown) => shown,
  ) => {
    const card = file && page.includes('id="upload-file"');
    let shown: string[] = [];
    const sent = pressed(page, outcome, {
      fill: [
        [/^(Reason|Note)$/, "The second quote."],
        ...(card
          ? ([
              ["What is it?", "Quote"],
              [/, up to /, file],
            ] as Fill)
          : []),
      ],
      edit: (entries) => {
        shown = entries.filter(([name]) => name === "evidence_id").map(([, id]) => String(id));
        return [
          ...change(shown).map((id): [string, string] => ["evidence_id", id]),
          ...entries.filter(([name]) => name !== "evidence_id"),
          ...(file && !card
            ? ([
                ["file", file],
                ["document_type_slug", "quote"],
              ] as [string, File | string][])
            : []),
        ];
      },
    });
    return { shown, sent };
  };
  const post = (sent: ReturnType<typeof pressed>) =>
    t.app.request(sent.action, {
      method: "POST",
      headers: { origin, ...sent.headers },
      body: sent.body,
    });
  const quoteFile = (text: string) => new File([text], "quote.txt", { type: "text/plain" });
  /**
   * `outcome` pressed with no file, and, where the checks' concerns hold it (the template's quote
   * checks find them on the harness's quotes), confirmed once, as the person does.
   */
  const confirmedPress = async (page: string, outcome: string) => {
    const first = await post(pressWith(page, outcome, undefined).sent);
    if (first.status !== 409) return first;
    return post(pressWith(await first.text(), `${outcome} anyway`, undefined).sent);
  };

  it("records a press with no file chosen on a page that takes one, as a browser posts it: multipart, an empty file part (D-13, covering)", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "No File Chosen" });
    await t.harness.decide("approver", other.case.id, "approval", "Return", {
      rationale: "A new quote, please.",
    });
    await t.harness.drain();
    const link = t.harness.linkIn(
      await messageTo(t, (m) => m.text.includes("returned"), "requester"),
    );
    // The new quote first, through Add file, which the same form posts elsewhere.
    const opened = await (await t.app.request(`/email/${link}`)).text();
    const added = await submit(t, opened, "Add file", {
      fill: [
        ["What is it?", "Quote"],
        [/, up to /, quoteFile("A new quote.")],
      ],
    });
    expect(added.status).toBe(303);
    const page = await (await followed(t, added)).text();
    const sent = pressed(page, "Submit");
    if (!(sent.body instanceof FormData)) throw new Error("The decision form is not multipart.");
    expect(sent.body.get("file")).toMatchObject({ name: "", size: 0 });
    expect(sent.body.get("document_type_slug")).toBeTruthy();
    expect(sent.body.get("upload_key")).toBeTruthy();
    const response = await post(sent);
    expect(response.status).toBe(303);
    expect(await (await followed(t, response)).text()).toContain("Decision recorded");
    const [decided] = await query<{ outcome: string }>(
      t,
      sql`SELECT outcome FROM decisions WHERE case_id = ${other.case.id} ORDER BY id DESC LIMIT 1`,
    );
    expect(decided?.outcome).toBe("Submit");
  });

  it("records nothing, the file chosen included, when the decision is refused, and says why", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    // A stale list of what was shown, so the decision is refused: the file and the decision are one
    // submit (quality api D-5), so the file is not added either.
    const { sent } = pressWith(page, "Submit", quoteFile("Second quote."), (s) => s.slice(1));
    const before = (await documentEvidence()).length;
    const response = await post(sent);
    expect(response.status).toBe(422);
    const shown = await response.text();
    expect(shown).toContain(">Not recorded</div>");
    expect(shown).not.toContain(">File added</div>");
    expect(shown).toContain(">The second quote.</textarea>");
    expect((await documentEvidence()).length).toBe(before);
    // A reload of that post sends the same body, and still adds nothing.
    expect((await post(sent)).status).toBe(422);
    expect((await documentEvidence()).length).toBe(before);
  });

  it("records nothing when the submit fails for any reason, and says so", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const { sent } = pressWith(page, "Submit", quoteFile("Fourth quote."));
    const failing = vi
      .spyOn(t.service, "emailSubmit")
      .mockRejectedValueOnce(new Error("Lost the database."));
    const before = (await documentEvidence()).length;
    try {
      const response = await post(sent);
      expect(response.status).toBe(500);
      expect(await response.text()).toContain("Nothing was recorded. Try again later.");
    } finally {
      failing.mockRestore();
    }
    expect((await documentEvidence()).length).toBe(before);
  });

  it("adds the file chosen and decides citing exactly what was shown, less what it replaced, plus it, once", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const { shown, sent } = pressWith(page, "Submit", quoteFile("Third quote, 180 each."));
    const response = await post(sent);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`/email/${secret}/decided`);
    const after = await followed(t, response);
    expect(after.status).toBe(200);
    expect(await after.text()).toContain("Decision recorded");
    const [added] = await query<{ id: string; supersedes_evidence_id: string | null }>(
      t,
      sql`SELECT e.id, e.supersedes_evidence_id FROM evidence e WHERE e.case_id = ${caseId} ORDER BY e.id DESC LIMIT 1`,
    );
    const cited = await query<{ evidence_ids: string[] }>(
      t,
      sql`SELECT d.evidence_ids FROM decisions d WHERE d.case_id = ${caseId} AND d.outcome = 'Submit'
           ORDER BY d.id DESC LIMIT 1`,
    );
    expect(added?.supersedes_evidence_id).toBeTruthy();
    expect(cited[0]?.evidence_ids).toEqual([
      ...shown.filter((id) => id !== added?.supersedes_evidence_id),
      added?.id,
    ]);
    // The same press again: the link is used, nothing more is added or recorded.
    const count = (await documentEvidence()).length;
    const twice = await post(sent);
    expect(twice.status).toBe(409);
    expect(await twice.text()).not.toContain("The file was added");
    expect((await documentEvidence()).length).toBe(count);
    // The page after is shown once, to the browser that decided; asked for again, the link's own page.
    const later = await t.app.request(`/email/${secret}/decided`);
    expect(later.status).toBe(303);
    expect(later.headers.get("location")).toBe(`/email/${secret}`);
  });

  it("records a Return without the file chosen with it, and says the file was not added", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Return With File" });
    await t.harness.drain();
    const approval = t.harness.linkIn(
      await messageTo(t, (m) => m.text.includes("Return With File")),
    );
    const page = await (await t.app.request(`/email/${approval}`)).text();
    const { shown, sent } = pressWith(page, "Return", quoteFile("Not for a return."));
    const count = async () =>
      (
        await query<{ n: number }>(
          t,
          sql`SELECT count(*)::int AS n FROM evidence WHERE case_id = ${other.case.id}`,
        )
      )[0]?.n;
    const before = await count();
    const response = await post(sent);
    expect(response.status).toBe(303);
    const after = await (await followed(t, response)).text();
    expect(after).toContain("Decision recorded");
    expect(after).toContain(">The file you chose was not added</div>");
    expect(await count()).toBe(before);
    const [returned] = await query<{ outcome: string; evidence_ids: string[] }>(
      t,
      sql`SELECT outcome, evidence_ids FROM decisions WHERE case_id = ${other.case.id} AND outcome = 'Return'`,
    );
    expect(returned).toEqual({ outcome: "Return", evidence_ids: shown });
  });

  it("sends a file press that lost the race to the page after, its decision recorded (D-1)", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Lost With File" });
    await t.harness.drain();
    const approval = t.harness.linkIn(await messageTo(t, (m) => m.text.includes("Lost With File")));
    const page = await (await t.app.request(`/email/${approval}`)).text();
    const decisions = async () =>
      (
        await query<{ outcome: string }>(
          t,
          sql`SELECT outcome FROM decisions WHERE case_id = ${other.case.id} ORDER BY id`,
        )
      ).map((d) => d.outcome);
    const before = await decisions();
    const stage = t.service.emailStageFile.bind(t.service);
    let won: Response | undefined;
    // The other press, through the same link, is recorded after this post has opened the link and
    // before its file is stored, so the file's link check finds the link used.
    vi.spyOn(t.service, "emailStageFile").mockImplementationOnce(async (...args) => {
      won = await confirmedPress(page, "Approve");
      return stage(...args);
    });
    const lost = await post(pressWith(page, "Approve", quoteFile("Sent too late.")).sent);
    expect(won?.status).toBe(303);
    expect(lost.status).toBe(303);
    expect(lost.headers.get("location")).toBe(`/email/${approval}/decided`);
    const after = await (await followed(t, lost)).text();
    expect(after).toContain("Decision recorded");
    expect(after).not.toContain(">The file you chose was not added</div>");
    // One decision, the winner's: the file press recorded nothing of its own.
    expect(await decisions()).toEqual([...before, "Approve"]);
  });

  it("decides with no file after a file was refused", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Refused Then Decided" });
    await t.harness.drain();
    const approval = t.harness.linkIn(
      await messageTo(t, (m) => m.text.includes("Refused Then Decided")),
    );
    const page = await (await t.app.request(`/email/${approval}`)).text();
    const recorded = () =>
      query<{ outcome: string }>(
        t,
        sql`SELECT outcome FROM decisions WHERE case_id = ${other.case.id}`,
      );
    // Read before the refused post, so the check after it can fail (D-14).
    const before = (await recorded()).length;
    // Approval asks for no file: the one chosen is refused, and nothing is recorded or added.
    const refused = await post(pressWith(page, "Approve", quoteFile("Not asked.")).sent);
    expect(refused.status).toBe(422);
    const said = await refused.text();
    expect(said).toContain(">Not added</div>");
    expect(said).toContain(">Not recorded</div>");
    expect(said).toContain(">The second quote.</textarea>");
    expect(await recorded()).toHaveLength(before);
    // Pressed again with no file, it records, the concerns confirmed once.
    const response = await confirmedPress(said, "Approve");
    expect(response.status).toBe(303);
    expect(await (await followed(t, response)).text()).toContain("Decision recorded");
    expect(await recorded()).toHaveLength(before + 1);
  });

  it("says a recorded decision was recorded when the page after cannot be kept", async () => {
    // A page case, not the purchase flow's: the lighter Sign-off (D-18).
    const other = await t.harness.emailedApproval("Kept Nowhere");
    const approval = other.secret;
    const page = await (await t.app.request(`/email/${approval}`)).text();
    const sealing = vi
      .spyOn(t.profile.ports.kms, "encrypt")
      .mockRejectedValueOnce(new Error("The key is not reachable."));
    try {
      const response = await post(pressWith(page, "Approve", undefined).sent);
      expect(response.status).toBe(303);
      // Nothing kept for the page after: the link's own page says it was used and what was decided.
      const decided = await followed(t, response);
      expect(decided.status).toBe(303);
      const own = await followed(t, decided);
      expect(own.status).toBe(410);
      const said = await own.text();
      expect(said).toContain("Approve");
      expect(said).not.toContain("Nothing was recorded");
    } finally {
      sealing.mockRestore();
    }
    const [decided] = await query<{ outcome: string }>(
      t,
      sql`SELECT outcome FROM decisions WHERE case_id = ${other.case.id} AND outcome = 'Approve'`,
    );
    expect(decided?.outcome).toBe("Approve");
  });
});

/**
 * A submit a Check holds, from the emailed page (docs/assisted-submission.md, Holding a submission;
 * A3): the post comes back with the list and a group per held Check, a reason for each, and no
 * script; the fixture adapter answers a quote without Acme with a concern.
 */
describe.skipIf(!hasDatabase())("the emailed page when a check holds the submit", () => {
  let t: TestApp;
  let secret: string;
  let caseId: string;
  const held = "This cannot be submitted yet. 1 check needs a fix or a reason.";
  const reason = (kind: string, more: string): Fill => [
    [kind, true],
    [CHECK_REASON_FIELD_LABEL, more],
  ];
  const history = () =>
    t.harness.sql(
      "admin",
      async (tx) =>
        (
          await tx.execute(
            sql`SELECT command, check_overrides FROM case_history WHERE case_id = ${caseId} ORDER BY sequence DESC LIMIT 1`,
          )
        ).rows as { command: string; check_overrides: { reason_kind: string; reason: string }[] }[],
    );

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    await purchaseWithChecks(t.harness, {
      documents: [
        yesNoCheck("vendor-on-quote", [{ document: "quote" }, { field: "vendor" }], {
          name: "Vendor on quote",
          setting: "require",
        }),
      ],
    });
    // The harness's model finds the quote clear; the app's fixture adapter will not.
    const started = await t.harness.purchaseToApproval({ vendor: "Northwind Held" });
    caseId = started.case.id;
    await t.harness.drain();
    // A Return from the approver's emailed page is never held, and drops a reason sent with it.
    const approval = t.harness.linkIn(await messageTo(t, (m) => m.text.includes("Northwind Held")));
    const page = await (await t.app.request(`/email/${approval}`)).text();
    const forged = [`reason_kind_${caseId}`, "check_wrong"] as [string, string];
    const returned = await decideOn(t, page, "Return", "New quote.", {
      edit: (entries) => [...entries, forged],
    });
    expect(returned.status).toBe(200);
    expect((await history())[0]).toEqual({ command: "decide", check_overrides: [] });
    await t.harness.drain();
    secret = t.harness.linkIn(await messageTo(t, (m) => m.text.includes("returned"), "requester"));
  });
  afterAll(async () => {
    await t?.close();
  });

  it("asks for a reason under the held check, marks Other without one, and records it", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const held422 = await decideOn(t, page, "Submit");
    expect(held422.status).toBe(422);
    const heldPage = await held422.text();
    expect(heldPage).toContain(`>${held}</div>`);
    expect(heldPage).toContain(">The check Vendor on quote found a concern.</p>");
    const runId = /name="reason_kind_([0-9a-f-]{36})"/.exec(heldPage)?.[1] ?? "";
    expect(
      heldPage.match(new RegExp(`type="radio" name="reason_kind_${runId}"`, "g")),
    ).toHaveLength(3);
    expect(heldPage).toContain(`name="reason_${runId}"`);
    expect(heldPage).not.toContain("<script");

    const empty = await decideOn(t, heldPage, "Submit", "", { fill: reason("Other", " ") });
    expect(empty.status).toBe(400);
    const marked = await empty.text();
    expect(marked).toMatch(
      new RegExp(`id="check-reason-${runId}-error"[^>]*>Enter a reason\\.</p>`),
    );
    expect(marked).toContain(`aria-describedby="check-reason-${runId}-error" aria-invalid="true"`);
    expect(marked).toContain(`value="other" checked`);
    expect((await history())[0]?.check_overrides).toEqual([]);

    // Another field's problem in the same answer stays above the form.
    const both = await decideOn(t, heldPage, "Submit", "x".repeat(10_001), {
      fill: [["Other", true]],
    });
    expect(both.status).toBe(400);
    const shown = await both.text();
    expect(shown).toMatch(/role="alert"[\s\S]*A reason is at most 10,000 characters\./);
    expect(shown).toMatch(
      new RegExp(`id="check-reason-${runId}-error"[^>]*>Enter a reason\\.</p>`),
    );

    const why = "Northwind is the trading name.";
    const recorded = await decideOn(t, marked, "Submit", "", { fill: reason("Other", why) });
    expect(recorded.status).toBe(200);
    expect(await recorded.text()).toContain("Decision recorded");
    expect((await history())[0]?.check_overrides).toEqual([
      expect.objectContaining({ check_run_id: runId, reason_kind: "other", reason: why }),
    ]);
  });
});

/**
 * An approval from the emailed page while the checks found a concern (clarity critique, decider):
 * one press of Approve records nothing and shows the concerns with one press to approve anyway, as
 * DocuSign takes the signer through each required field before Finish; Return goes at once.
 */
describe.skipIf(!hasDatabase())("the emailed approval while the checks found a concern", () => {
  let t: TestApp;
  let caseId: string;
  let page: string;
  let emailed: OutboundEmail;
  const approvals = () =>
    query<{ outcome: string }>(
      t,
      sql`SELECT d.outcome FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
           WHERE d.case_id = ${caseId} AND cr.requirement_id = 'approval'`,
    );

  /** A purchase whose quote has text for its check to read, at its approval, the checks run. */
  const toApproval = async (item: string) => {
    const started = await t.harness.startPurchase({
      amount: "26000",
      vendor: "Northwind",
      item,
      reason: "New chairs",
    });
    const id = started.case.id;
    await bindQuote(t.harness, id, `Quote from Harbor Tyres for ${item}. Total 26,000.`);
    await t.harness.decide("requester", id, "documents", "Submit");
    await t.harness.decide("reviewer", id, "budget", "Approve");
    await t.harness.decide("reviewer", id, "legal", "Approve");
    await t.harness.drain();
    return id;
  };

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    await purchaseWithChecks(t.harness, {
      quote: [yesNoCheck("vendor-on-quote", [{ document: "quote" }], { name: "Vendor on quote" })],
    });
    // The quote's check finds a concern on every case here.
    t.harness.useModel(
      scriptedModel({
        answers: { "vendor-on-quote": { type: "yes_no", yes: 0.05, confidence: 0.95 } },
      }),
    );
    caseId = await toApproval("Concern chairs");
    emailed = await messageTo(t, (m) => m.text.includes("Concern chairs"));
    const secret = t.harness.linkIn(emailed);
    page = await (await t.app.request(`/email/${secret}`)).text();
  });
  afterAll(async () => {
    await t?.close();
  });

  it("names the concerns in the email that asks to decide", () => {
    expect(emailed.text).toContain(`${noticeConcerns(1)}\n- Vendor on quote`);
  });

  it("holds Approve for one confirmation that names the concerns, then records it", async () => {
    expect(page).toContain("Vendor on quote");
    const held = await decideOn(t, page, "Approve", "", {}, { confirm: false });
    expect(held.status).toBe(409);
    const shown = await held.text();
    expect(shown).toContain("Approve with 1 concern?");
    // Each concern beside how often reviewers agreed with its check, on the page and the question.
    const sentence = `The check Vendor on quote found a concern. ${trackRecordSentence({ hits: 0, scored: 0 })}`;
    expect(page).toContain(sentence);
    expect(shown).toContain(sentence);
    // The question is where the form's action lands, its heading focused (clarity review, 13).
    const heading = screenOf(shown).getByRole("heading", { name: "Approve with 1 concern?" });
    const landing = /id="decision"/.test(shown) && /\/decide#([a-z-]+)"/.exec(shown)?.[1];
    expect(heading.closest('[role="alert"]')?.getAttribute("id")).toBe(landing);
    expect(heading).toHaveAttribute("autofocus");
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(await approvals()).toEqual([]);

    const recorded = await decideOn(t, shown, "Approve anyway");
    expect(recorded.status).toBe(200);
    expect(await approvals()).toEqual([{ outcome: "Approve" }]);
  });

  it("asks again when the concerns it was shown are not the ones there now", async () => {
    await toApproval("Stale chairs");
    const secret = t.harness.linkIn(await messageTo(t, (m) => m.text.includes("Stale chairs")));
    const first = await (await t.app.request(`/email/${secret}`)).text();
    const forged = await decideOn(
      t,
      first,
      "Approve",
      "",
      { edit: (entries) => [...entries, ["concerns_seen", "an older set"]] },
      { confirm: false },
    );
    expect(forged.status).toBe(409);
    expect(await forged.text()).toContain("Approve with 1 concern?");
  });

  it("never holds a Return", async () => {
    const returnedId = await toApproval("Returned chairs");
    const secret = t.harness.linkIn(await messageTo(t, (m) => m.text.includes("Returned chairs")));
    const returnPage = await (await t.app.request(`/email/${secret}`)).text();
    const sent = await decideOn(t, returnPage, "Return", "Get a second quote.");
    expect(sent.status).toBe(200);
    const returned = await query<{ outcome: string }>(
      t,
      sql`SELECT d.outcome FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
           WHERE d.case_id = ${returnedId} AND cr.requirement_id = 'approval'`,
    );
    expect(returned).toEqual([{ outcome: "Return" }]);
  });
});

/**
 * A Return's asks named by hand on the emailed page (docs/assisted-submission.md, Return asks): a
 * checkbox per candidate, labelled by its sentence, no script; the ticks travel only with an
 * Outcome that returns, and a refusal comes back at the group with the ticks kept.
 */
describe.skipIf(!hasDatabase())("the emailed Return's asks", () => {
  let t: TestApp;
  const asksOf = (caseId: string) =>
    query<{ outcome: string; asks: unknown[] }>(
      t,
      sql`SELECT outcome, asks FROM decisions WHERE case_id = ${caseId} ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    );
  /** A case at approval, the approver's emailed page, and its candidates by sentence. */
  const atApproval = async (vendor: string) => {
    const started = await t.harness.purchaseToApproval({ vendor });
    await t.harness.drain();
    const secret = t.harness.linkIn(await messageTo(t, (m) => m.text.includes(vendor)));
    const page = await (await t.app.request(`/email/${secret}`)).text();
    const resolved = await t.service.resolveMagicLink(secret);
    if (!resolved.ok) throw new Error(resolved.reason);
    const view = await t.service.emailLanding(resolved.link, secret);
    const tick = (text: string): [string, string] => {
      const c = view.asks?.candidates.find((x) => x.text === text);
      return ["asks", JSON.stringify({ about: c?.about, outcomes: c?.outcomes })];
    };
    return { caseId: started.case.id, page, view, tick };
  };

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
  });
  afterAll(async () => {
    await t?.close();
  });

  it("offers a checkbox per candidate by its sentence, and records the ticks on a return", async () => {
    const { caseId, page, view } = await atApproval("Northwind Asks");
    expect(view.asks?.candidates.map((c) => c.outcomes)).toEqual(
      view.asks?.candidates.map(() => ["Return"]),
    );
    expect(screenOf(page).getByRole("group", { name: "Asks" })).toBeTruthy();
    const boxes = page.match(/<input type="checkbox" name="asks"/g) ?? [];
    expect(boxes).toHaveLength(view.asks?.candidates.length ?? -1);
    expect(page).toContain(">Replace the quote.</label>");
    expect(page).toContain(">Change Vendor.</label>");
    expect(page).not.toContain("<script");
    const sent = await decideOn(t, page, "Return", "The quote is not signed.", {
      fill: [
        ["Replace the quote.", true],
        ["Change Vendor.", true],
      ],
    });
    expect(sent.status).toBe(200);
    expect((await asksOf(caseId))[0]).toEqual({
      outcome: "Return",
      asks: [
        { id: "1", about: { document: "quote" }, text: "Replace the quote.", origin: "named" },
        { id: "2", about: { field: "vendor" }, text: "Change Vendor.", origin: "named" },
      ],
    });
  });

  it("drops the ticks with an Outcome they do not belong to", async () => {
    const { caseId, page } = await atApproval("Northwind Approves");
    const sent = await decideOn(t, page, "Approve", "", { fill: [["Replace the quote.", true]] });
    expect(sent.status).toBe(200);
    expect((await asksOf(caseId))[0]).toEqual({ outcome: "Approve", asks: [] });
  });

  it("shows a refusal at the group, with the ticks kept", async () => {
    const { caseId, page, tick } = await atApproval("Northwind Refused");
    const quote = tick("Replace the quote.");
    const unknown: [string, string] = [
      "asks",
      JSON.stringify({ about: { field: "colour" }, outcomes: ["Return"] }),
    ];
    // One no page offers, added by hand.
    const refused = await decideOn(t, page, "Return", "The quote is not signed.", {
      fill: [["Replace the quote.", true]],
      edit: (entries) => [...entries, unknown],
    });
    expect(refused.status).toBe(400);
    const shown = await refused.text();
    expect(shown).toMatch(
      /aria-describedby="asks-help asks-error">\s*<legend[^>]*>Asks<\/legend>\s*<p id="asks-help"[^>]*>[^<]*<\/p>\s*<p id="asks-error"[^>]*>That is not something this return can ask for\.<\/p>/,
    );
    expect(shown).toContain(`value="${escapeHtml(quote[1])}" checked`);
    // Said at the group, and linked to it from the form's summary of its problems (GOV.UK).
    expect(shown).toMatch(/<div id="problems"[^>]*>[\s\S]*?<a href="#asks-first"/);
    expect(shown).toContain(">The quote is not signed.</textarea>");
    // Nothing was recorded: the newest decision is still the review's.
    expect((await asksOf(caseId))[0]?.outcome).not.toBe("Return");
  });
});

/**
 * An External Participant's emailed page (2; docs/api-surface.md, Emailed pages): their own page,
 * whoever is signed in on this browser; a file added without a name ticks its type; the decision
 * records under the System's session as them and answers "Sent"; a comment is refused; only their
 * own file downloads; and the used link names the Case and their Decision alone.
 */
describe.skipIf(!hasDatabase())("an External Participant's emailed page", () => {
  let t: TestApp;
  let f: PartyFixture;
  let secret: string;
  let caseId: string;
  const _upload = (type: string | undefined, text: string) => {
    const body = new FormData();
    body.set("file", new File([text], `${text}.txt`, { type: "text/plain" }));
    if (type) body.set("document_type_slug", type);
    return t.app.request(`/email/${secret}/evidence`, {
      method: "POST",
      headers: { origin: new URL(t.profile.publicUrl).origin },
      body,
    });
  };
  const page = async (cookie?: string) =>
    (await t.app.request(`/email/${secret}`, cookie ? { headers: { cookie } } : {})).text();

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    f = await partyFixture(t.harness);
    await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
    caseId = (await f.start(f.ferncliff)).id;
    ({ secret } = await f.linkTo("dana@ferncliff.example"));
  });
  afterAll(async () => {
    await t?.close();
  });

  it("shows her own page, naming no member signed in on the browser but her inviter", async () => {
    for (const shown of [await page(), await page(await t.cookieFor("reviewer"))]) {
      expect(shown).toContain("For Dana Reyes · Not you? Close this page.");
      expect(shown).toContain("asks Ferncliff Housing Alliance for Quarter 2 reports.</h1>");
      expect(shown).not.toMatch(/Rowan Reviewer|Riley Requester|signed in|Comment|Evidence|>Name</);
      expect(shown.match(/, still needed</g)).toHaveLength(2);
    }
  });

  it("adds both files and submits with one press, citing both, once (outside slice B)", async () => {
    const documents = async () =>
      (
        await query(
          t,
          sql`SELECT e.id FROM evidence e WHERE e.case_id = ${caseId} AND e.kind = 'document'`,
        )
      ).length;
    const before = await documents();
    const shown = await page();
    // One row per asked document, each with its own file field in the decision's one form.
    expect(shown).toContain('name="file[financial-report]"');
    expect(shown).toContain('name="file[performance-report]"');
    expect(shown).not.toMatch(/What is it\?|>Add file</);
    const fields = [
      ...shown.matchAll(/<input type="hidden" name="evidence_id" value="([^"]+)">/g),
    ].map((m) => m[1] ?? "");
    const body = new FormData();
    for (const id of fields) body.append("evidence_id", id);
    body.set("file[financial-report]", new File(["Q2 financial"], "q2-financial.txt"));
    body.set("file[performance-report]", new File(["Q2 performance"], "q2-performance.txt"));
    body.set("rationale", "Both reports are attached.");
    body.set("outcome", "Submit");
    const send = () =>
      t.app.request(`/email/${secret}/decide`, {
        method: "POST",
        headers: { origin: new URL(t.profile.publicUrl).origin },
        body,
      });
    const posted = await send();
    expect(posted.status).toBe(303);
    const sent = await followed(t, posted);
    expect(sent.status).toBe(200);
    const done = await sent.text();
    expect(done).toContain("<title>Sent</title>");
    // The page after names each file by the version she sent (O13).
    expect(done).toContain("q2-financial.txt");
    expect(done).toContain("q2-performance.txt");
    expect(done).toContain("looks at it next. If it needs more, you will get a new email.");
    const [decided] = await query<{ channel: string; rationale: string; evidence_ids: string[] }>(
      t,
      sql`SELECT channel, rationale, evidence_ids FROM decisions WHERE case_id = ${caseId} ORDER BY id DESC LIMIT 1`,
    );
    expect(decided?.channel).toBe("email");
    expect(decided?.rationale).toBe("Both reports are attached.");
    const bound = await query<{ id: string }>(
      t,
      sql`SELECT e.id FROM evidence e JOIN case_history h ON h.id = e.history_id
           WHERE e.case_id = ${caseId} AND e.kind = 'document' AND h.channel = 'email'`,
    );
    expect(bound).toHaveLength(2);
    // The decision cites what she was shown and both files.
    expect(decided?.evidence_ids).toEqual(
      expect.arrayContaining([...fields, ...bound.map((b) => b.id)]),
    );
    // The link is used: the page is gone, and the same post again adds and records nothing.
    expect((await t.app.request(`/email/${secret}`)).status).toBe(410);
    expect((await send()).status).toBe(409);
    expect(await documents()).toBe(before + 2);
  });

  it("refuses Submit with no new file after a Return, saying what to add at the file, the file still needed (O8)", async () => {
    const returnedCase = (await f.start(f.ferncliff)).id;
    await submitReports(t.harness, (await f.linkTo("dana@ferncliff.example")).link);
    await t.harness.decide("reviewer", returnedCase, REVIEW, "Return", {
      rationale: "The performance report covers July only.",
      asks: [{ about: { document: "performance-report" }, origin: "named" }],
    });
    const again = (await f.linkTo("dana@ferncliff.example")).secret;
    const before = await (await t.app.request(`/email/${again}`)).text();
    expect(before.match(/, still needed</g)).toHaveLength(1);
    expect(before).toContain("Add the performance report above, then Submit.");
    expect(before).not.toContain("Everything asked for is here.");
    // A plain form post, as with no script: Submit with no file chosen.
    const fields = [
      ...before.matchAll(/<input type="hidden" name="evidence_id" value="([^"]+)">/g),
    ].map((m): [string, string] => ["evidence_id", m[1] ?? ""]);
    const posted = await t.postForm(`/email/${again}/decide`, [...fields, ["outcome", "Submit"]]);
    expect(posted.status).toBe(422);
    const refused = await posted.text();
    // What to do, said at the file, never the step's "not ready for Submit" (clarity critique).
    expect(refused).toContain("Add a new performance report.");
    expect(refused).not.toContain("is not ready for Submit");
    expect(refused.match(/, still needed</g)).toHaveLength(1);
    const [latest] = await query<{ effect: string }>(
      t,
      sql`SELECT effect FROM decisions WHERE case_id = ${returnedCase} ORDER BY id DESC LIMIT 1`,
    );
    expect(latest).toEqual({ effect: "returns" });
  });

  it("does not serve a file toward another requirement or a member's", async () => {
    const minutes = await t.harness.seedDocument({
      name: "Board minutes",
      typeSlug: "performance-report",
      projectId: f.projectId,
      by: "admin",
    });
    const c = await f.start(f.ferncliff);
    const added = await t.harness.run<{ evidence: { id: string }[] }>("add-evidence", "admin", {
      project_id: f.projectId,
      case_id: c.id,
      kind: "document",
      document_version_id: minutes.versionIds[0],
      requirement_id: REPORTS,
    });
    ({ secret } = await f.linkTo("dana@ferncliff.example"));
    const shown = await page();
    expect(shown).toContain("Board minutes-1.txt");
    expect(shown).toContain("Added by ");
    const id = added.evidence.at(-1)?.id;
    expect((await t.app.request(`/email/${secret}/evidence/${id}`)).status).toBe(404);
  });
});

/**
 * The access code on an External Participant's page (wave 7; docs/api-surface.md, Emailed pages):
 * asked before anything of the case shows, a wrong code says the tries left, the right one gives
 * the browser a sealed proof on the link's path, and a post without it shows the code's page.
 */
describe.skipIf(!hasDatabase())("an External Participant's access code", () => {
  let t: TestApp;
  let f: PartyFixture;
  let secret: string;
  let caseId: string;

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    f = await partyFixture(t.harness, { [REPORTS]: { requireAccessCode: true } });
    await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
    caseId = (await f.start(f.ferncliff)).id;
    await t.harness.drain();
    // Her email waits for the code, which goes once it is set.
    expect(f.mailTo("dana@ferncliff.example")).toEqual([]);
    const [dana] = (await query<{ actor_id: string }>(
      t,
      sql`SELECT actor_id FROM external_participants WHERE email = 'dana@ferncliff.example'`,
      "system",
    )) as { actor_id: string }[];
    await t.harness.run("set-access-code", "admin", {
      project_id: f.projectId,
      case_id: caseId,
      actor_id: dana?.actor_id,
      code: "RIVER-42",
    });
    ({ secret } = await f.linkTo("dana@ferncliff.example"));
  });

  /** A multipart post past the upload limit, which the body limit answers before any route. */
  const oversized = (path: string) => {
    const body = new FormData();
    body.set("outcome", "Submit");
    body.set("file", new File(["x".repeat(EMAIL_UPLOAD_LIMIT + 1)], "big.pdf"));
    return t.app.request(`/email/${secret}${path}`, {
      method: "POST",
      headers: { origin: new URL(t.profile.publicUrl).origin },
      body,
    });
  };

  it("shows the code's page, never the ask, for a body over the limit and for a download without the code", async () => {
    for (const path of ["/evidence", "/decide"]) {
      const answer = await oversized(path);
      const shown = await answer.text();
      expect(shown, path).toContain(">Enter your access code</h1>");
      expect(shown, path).not.toContain("Quarter 2 reports");
    }
    const download = await t.app.request(`/email/${secret}/evidence/${caseId}`);
    expect(download.status).toBe(403);
    expect(await download.text()).toContain(">Enter your access code</h1>");
  });
  afterAll(async () => {
    await t?.close();
  });

  it("asks for the code first, counts a wrong one, and opens the page with the right one on this browser only", async () => {
    const asked = await (await t.app.request(`/email/${secret}`)).text();
    expect(asked).toContain(">Enter your access code</h1>");
    expect(asked).not.toContain("Quarter 2 reports");
    // A post without the code's proof records nothing and shows the code's page.
    const blind = await t.postForm(`/email/${secret}/decide`, [["outcome", "Submit"]]);
    expect(blind.status).toBe(403);
    expect(await blind.text()).toContain(">Enter your access code</h1>");
    const wrong = await t.postForm(`/email/${secret}/access-code`, [["code", "OCEAN-42"]]);
    expect(wrong.status).toBe(422);
    const said = await wrong.text();
    expect(said).toContain("That code is not right. 4 tries left.");
    expect(said).not.toContain("OCEAN");
    const right = await t.postForm(`/email/${secret}/access-code`, [["code", "river42"]]);
    expect(right.status).toBe(303);
    const cookie = right.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(
      /^ofrecord_email_code=[\w-]+; Max-Age=1800; Path=\/email\/[\w-]+; HttpOnly/,
    );
    expect(cookie).not.toMatch(/RIVER|river/);
    const shown = await (
      await t.app.request(`/email/${secret}`, { headers: { cookie: cookie.split(";")[0] ?? "" } })
    ).text();
    expect(shown).toContain("asks Ferncliff Housing Alliance for Quarter 2 reports.</h1>");
    // Another browser, without the proof, is asked again.
    expect(await (await t.app.request(`/email/${secret}`)).text()).toContain(
      ">Enter your access code</h1>",
    );
    const events = await query<{ detail: unknown }>(
      t,
      sql`SELECT detail FROM audit_events WHERE kind LIKE 'access_code.%'`,
      "system",
    );
    expect(JSON.stringify(events)).not.toMatch(/RIVER|OCEAN/i);
  });
});

/**
 * Stepping aside from the emailed page (wave 7, outside O25), and one-click unsubscribe (ET-7): a
 * server form, posted, answered with what was done; the unsubscribe link changes nothing on GET.
 */
describe.skipIf(!hasDatabase())("stepping aside and hearing less from an email", () => {
  let t: TestApp;
  let secret: string;
  let caseId: string;
  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    await t.harness.installPurchaseRequest();
    await t.harness.grantRole("admin", "Approver");
    const started = await t.harness.purchaseToApproval({
      vendor: "Aside Mail",
      item: "Aside laptops",
    });
    caseId = started.case.id;
    await t.harness.drain();
    secret = t.harness.linkIn(
      await messageTo(t, (m) => m.text.includes("Aside laptops") && m.text.includes("Approval")),
    );
  });
  afterAll(async () => {
    await t?.close();
  });

  it("refuses a step aside posted from another site, changing nothing", async () => {
    const posted = await t.app.request(`/email/${secret}/aside`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://elsewhere.example",
      },
      body: "reason=Away",
    });
    expect(posted.status).toBe(403);
    expect(await (await t.app.request(`/email/${secret}`)).text()).toContain('action="/email/');
  });

  it("offers Step aside while others may decide, records it with the reason as a comment, and says who is asked", async () => {
    const page = await (await t.app.request(`/email/${secret}`)).text();
    expect(page).toContain(`<form method="post" action="/email/${secret}/aside#cant"`);
    const done = await t.postForm(`/email/${secret}/aside`, [["reason", "Away until Monday."]]);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("You stepped aside. Avery Admin is asked now.");
    const [said] = await query<{ body: string; channel: string }>(
      t,
      sql`SELECT (SELECT v.body FROM comment_versions v WHERE v.comment_id = c.id ORDER BY v.id DESC LIMIT 1) AS body, c.channel
            FROM comments c WHERE c.case_id = ${caseId} ORDER BY c.id DESC LIMIT 1`,
    );
    expect(said).toEqual({
      body: "Approval: I stepped aside. Away until Monday.",
      channel: "email",
    });
    // The link no longer opens what it asked: the person is no longer asked, and nothing is said.
    const again = await t.postForm(`/email/${secret}/aside`, [["reason", "Again."]]);
    expect(again.status).toBeGreaterThanOrEqual(400);
    const repeated = await query<{ body: string }>(
      t,
      sql`SELECT v.body FROM comments c JOIN comment_versions v ON v.comment_id = c.id
            WHERE c.case_id = ${caseId} AND v.body LIKE '%Again.%'`,
    );
    expect(repeated).toEqual([]);
  });

  it("asks before it unsubscribes, changes nothing on GET, and turns the kind off on the one-click POST", async () => {
    const mention = await t.harness.run<{ id: string }>("create-comment", "requester", {
      case_id: caseId,
      body: `@[Ada Approver](actor:${t.harness.people.approver.id}) a look, please.`,
    });
    expect(mention.id).toBeTruthy();
    await t.harness.run("update-notification-preferences", "approver", {
      modes: { mentioned: "immediate" },
    });
    await t.harness.run("create-comment", "requester", {
      case_id: caseId,
      body: `@[Ada Approver](actor:${t.harness.people.approver.id}) once more.`,
    });
    t.harness.clock.advance(10 * 60_000);
    await t.harness.drain();
    const mail = await messageTo(t, (m) => m.text.includes("once more."), "approver");
    const header = mail.headers?.["List-Unsubscribe"] ?? "";
    const path = new URL(/^<(.+)>$/.exec(header)?.[1] ?? "http://x/").pathname;
    expect(path).toMatch(/^\/email\/unsubscribe\//);
    const asked = await t.app.request(path);
    expect(asked.status).toBe(200);
    expect(await asked.text()).toContain(">Stop these emails</button>");
    const mode = async () =>
      (
        await t.harness.run<{ modes: { mentioned: string } }>(
          "get-notification-preferences",
          "approver",
          {},
        )
      ).modes.mentioned;
    expect(await mode()).toBe("immediate");
    // The mail provider posts with no Origin at all, as Gmail does, and the one-click POST takes it.
    const posted = await t.app.request(path, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(posted.status).toBe(200);
    expect(await mode()).toBe("off");
    // From another origin, too, since the mail client sends it.
    await t.harness.run("update-notification-preferences", "approver", {
      modes: { mentioned: "immediate" },
    });
    const crossSite = await t.app.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://mail.google.com",
      },
      body: "List-Unsubscribe=One-Click",
    });
    expect(crossSite.status).toBe(200);
    expect(await mode()).toBe("off");
    expect((await t.app.request("/email/unsubscribe/not-a-token")).status).toBe(404);
  });
});
