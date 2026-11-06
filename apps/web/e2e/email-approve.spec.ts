import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import type { APIRequestContext } from "@playwright/test";
import type { Page } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { organizationSlug, requireService } from "./support/env.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import {
  headers,
  htmlCheck,
  type MailpitMessage,
  type MailpitSummary,
  magicLink,
  message,
  search,
} from "./support/mailpit.ts";
import { decideBar, scanStatic } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { driveToApproval } from "./support/purchase.ts";
import { signIn } from "./support/session.ts";

/**
 * Acceptance criterion 3 (docs/phase-1-plan.md, package 7): an approver decides from the emailed
 * link on a phone with JavaScript off, and the decision is recorded on the email channel. Runs in
 * the phone-no-js project only. The inbox is never cleared; the run's marker finds its own message.
 */

type HistoryEntry = Pick<
  HistoryEntryPublic,
  "command" | "requirement_id" | "channel" | "actor_id" | "milestones_after"
>;

const approverAddress = "approver@example.com";
const approverName = "Ada Approver";
const outcomes = ["Approve", "Return", "Reject"] as const;
// caniemail's slugs some client supports only in part, each a nicety the notice reads without.
const partlySupported = [
  "html-body",
  "html-style",
  "css-at-media",
  "css-margin",
  "css-padding",
  "css-line-height",
  "css-width",
  "css-max-width",
  "css-display",
  "css-border",
  "css-border-radius",
  "css-background-color",
  "css-font-weight",
  "css-letter-spacing",
  "css-text-decoration",
  "css-overflow-wrap",
  "css-word-break",
];

/** The sender the API is configured with; the default matches apps/api/src/env.ts. */
const senderAddress = () =>
  /<([^<>]+)>\s*$/.exec(process.env.EMAIL_FROM ?? "")?.[1] ??
  process.env.EMAIL_FROM ??
  "no-reply@ofrecord.local";

test("an approver approves from the emailed link at phone width with JavaScript off", async ({
  page,
  browser,
  playwright,
  origin,
}) => {
  test.setTimeout(120_000);
  const mailpitUrl = requireService("MAILPIT_URL");
  test.skip(!mailpitUrl, "MAILPIT_URL is not set, so there is no inbox to read the email from.");
  const inbox = mailpitUrl as string;
  const organization = organizationSlug();
  const marker = runMarker();
  const rationale = `Approved from phone ${marker}`;
  const contexts: APIRequestContext[] = [];

  try {
    const { requester, reviewer, approverId } =
      await test.step("sign in the three people", async () => {
        const signInAs = (username: string) => signIn(playwright, origin, organization, username);
        const requester = await signInAs("requester");
        contexts.push(requester.ctx);
        const reviewer = await signInAs("reviewer");
        contexts.push(reviewer.ctx);
        // One sign-in makes the invited approver an active Member who can be assigned. The session
        // is then dropped, so the phone below carries no cookie of theirs.
        const approver = await signInAs("approver");
        expect(approver.memberEmail).toBe(approverAddress);
        await approver.ctx.dispose();
        return { requester, reviewer, approverId: approver.actorId };
      });

    const driven = await test.step("drive a purchase request to its Approval", () =>
      driveToApproval({
        requester: requester.ctx,
        reviewer: reviewer.ctx,
        marker,
        baseURL: origin,
      }));
    const { casePath } = driven;
    const requesterApi = api(requester.ctx);
    await test.step("the reviewer comments, with a link, through the API", () =>
      api(reviewer.ctx).post("/api/v1/comments", {
        case_id: driven.caseId,
        body: `**Please** check [the signed quote](https://example.com/quote) ${marker}`,
      }));
    const approvalDecides = async () =>
      (await requesterApi.get<Page<HistoryEntry>>(`${casePath}/history?limit=200`)).items.filter(
        (h) => h.command === "decide" && h.requirement_id === "approval",
      );

    const { mail, link } = await test.step("find the approver's email in Mailpit", async () => {
      let hits: MailpitSummary[] = [];
      await expect
        .poll(
          async () => {
            hits = await search(inbox, `to:${approverAddress} ${marker}`);
            return hits.length;
          },
          { message: "one email to the approver for this run", ...pollOptions },
        )
        .toBe(1);
      const mail: MailpitMessage = await message(inbox, (hits[0] as MailpitSummary).ID);
      expect(mail.To.map((to) => to.Address)).toEqual([approverAddress]);
      expect(mail.To[0]?.Name).toBe(approverName);
      expect(mail.From.Address).toBe(senderAddress());
      // The subject names the item: the ask, the record's title, and its first key fact.
      expect(mail.Subject).toMatch(new RegExp(`^Approve: Northwind ${marker}`));
      expect(mail.Text).toContain(`Northwind ${marker}`);
      const sent = await headers(inbox, mail.ID);
      const messageId = Object.entries(sent).find(
        ([name]) => name.toLowerCase() === "message-id",
      )?.[1];
      expect(messageId?.[0], "the email carries a Message-ID").toBeTruthy();

      const link = magicLink(mail.Text);
      expect(link, "the email text carries the magic link").toBeTruthy();
      expect(new URL(link as string).origin).toBe(origin);
      expect(mail.HTML).toContain(`href="${link}"`);
      return { mail, link: link as string };
    });
    const secretPath = new URL(link).pathname;

    await test.step("the notice's HTML holds in mail clients and on a phone", async () => {
      const check = await htmlCheck(inbox, mail.ID);
      const unexpected = check.Warnings.filter((w) => !partlySupported.includes(w.Slug));
      expect(unexpected.map((w) => `${w.Slug}: ${w.Title}`)).toEqual([]);
      await scanStatic(browser, mail.HTML, async (notice, colorScheme) => {
        const button = await notice.getByRole("link", { name: "Review and decide" }).boundingBox();
        expect(button?.height, `the ${colorScheme} button's height`).toBeGreaterThanOrEqual(44);
      });
    });

    await test.step("open the link on a phone with no session and no JavaScript", async () => {
      const cookies = await page.context().cookies();
      // The session cookie by either name: __Host- on HTTPS (SESSION_COOKIE, apps/api/src/caller.ts).
      expect(
        cookies.map((c) => c.name).filter((n) => /^(__Host-)?ofrecord_session$/.test(n)),
      ).toEqual([]);

      const landing = await page.goto(link);
      expect(landing?.status(), `the landing page for ${mail.Subject}`).toBe(200);
      // The conditions of the decision are on the first screen, above the bar held at its foot,
      // so nothing is approved without them in view (GitHub's merge box).
      const conditions = await page.locator("#conditions").boundingBox();
      const bar = await decideBar(page).boundingBox();
      expect(conditions, "the conditions are laid out").not.toBeNull();
      expect(conditions?.y, "the conditions start on the first screen").toBeLessThan(844);
      expect(
        (conditions?.y ?? 0) + (conditions?.height ?? 0),
        "the conditions end above the bar",
      ).toBeLessThanOrEqual(bar?.y ?? 0);
      await expect(page.getByText(approverName).first()).toBeVisible();
      await expect(
        page.getByText(new RegExp(`Case ${driven.caseNumber}\\b`)).first(),
      ).toBeVisible();
      await expect(page.getByText("Purchase request").first()).toBeVisible();
      await expect(page.getByText(`Northwind ${marker}`).first()).toBeVisible();
      await expect(page.getByText("30,000.00 USD").first()).toBeVisible();
      await expect(page.getByText(`Quote ${marker}`).first()).toBeVisible();
      await expect(page.getByText(`Justification ${marker}`).first()).toBeVisible();
      await expect(page.getByText(`Not ${approverName}?`).first()).toBeVisible();
      // The discussion, read only, after the evidence: the comment's markdown rendered.
      const comments = page.locator("section", {
        has: page.getByRole("heading", { level: 2, name: "Comments" }),
      });
      await expect(comments.getByText("Rowan Reviewer")).toBeVisible();
      await expect(comments.locator("strong")).toHaveText("Please");
      await expect(comments.getByRole("link", { name: "the signed quote" })).toHaveAttribute(
        "href",
        "https://example.com/quote",
      );

      // One decision form, its reason, and the Outcomes in the bar held at the foot of the screen,
      // Approve first, each button posting its Outcome's name to the form by its id.
      const form = page.locator(`form[action="${secretPath}/decide#problems"]`);
      await expect(form).toHaveCount(1);
      await expect(form).toHaveAttribute("method", /^post$/i);
      const why = form.locator('textarea[name="rationale"]');
      await expect(why).toHaveCount(1);
      await expect(why).not.toHaveAttribute("required");
      await expect(form.getByText("Needed for Return and Reject.")).toBeVisible();
      const buttons = decideBar(page).locator('button[type="submit"][name="outcome"]');
      await expect(buttons).toHaveText([...outcomes]);
      for (const [i, outcome] of outcomes.entries()) {
        await expect(buttons.nth(i)).toHaveAttribute("value", outcome);
        await expect(buttons.nth(i)).toHaveAttribute("form", "decision");
        const size = await buttons.nth(i).boundingBox();
        expect(size?.height, `the ${outcome} button's height`).toBeGreaterThanOrEqual(44);
      }
      const files = page.locator(`a[href^="${secretPath}/evidence/"]`);
      expect(await files.count(), "the evidence links").toBeGreaterThan(0);
      for (const file of await files.all()) {
        const size = await file.boundingBox();
        expect(size?.height, "an evidence link's height").toBeGreaterThanOrEqual(44);
      }

      // Locators measure without page scripts, so this holds with JavaScript off.
      const box = await page.getByRole("button", { name: "Approve", exact: true }).boundingBox();
      expect(box, "the Approve button is laid out").not.toBeNull();
      const edge = (box as { x: number; width: number }).x + (box as { width: number }).width;
      expect(edge).toBeLessThanOrEqual(390);
    });

    await test.step("comment from the page, which keeps the link for the decision", async () => {
      const said = `Approving now ${marker}`;
      await page.getByLabel("Add a comment", { exact: true }).fill(said);
      const [answer] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            new URL(r.url()).pathname === `${secretPath}/comment`,
        ),
        page.getByRole("button", { name: "Comment", exact: true }).click(),
      ]);
      // Sent on to the page, so a reload posts nothing again.
      expect(answer.status()).toBe(303);
      await expect(page).toHaveURL(`${secretPath}#comment`);
      await expect(page.getByRole("status")).toContainText("Comment posted");
      const comments = page.locator("section", {
        has: page.getByRole("heading", { level: 2, name: "Comments" }),
      });
      await expect(comments.getByText(said)).toBeVisible();
      const size = await page.getByRole("button", { name: "Comment", exact: true }).boundingBox();
      expect(size?.height, "the Comment button's height").toBeGreaterThanOrEqual(44);
      // On the case, the comment is the approver's, made by email.
      const listed = await requesterApi.get<
        Page<{ body: string; author_actor_id: string; channel: string }>
      >(`/api/v1/comments?case_id=${driven.caseId}&replies=true`);
      expect(listed.items.find((c) => c.body === said)).toMatchObject({
        author_actor_id: approverId,
        channel: "email",
      });
    });

    await test.step("say I can't do this, which tells whoever may reassign it and keeps the link (outside O25)", async () => {
      const why = `Away until Monday ${marker}`;
      await page.getByText("Can't do this?", { exact: true }).click();
      // The approver may not reassign, so the link offers no way to.
      await expect(page.getByRole("link", { name: "Sign in to reassign" })).toHaveCount(0);
      await scanStatic(browser, await page.content());
      await page.getByLabel("Why?").fill(why);
      const [answer] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === "POST" && new URL(r.url()).pathname === `${secretPath}/cant`,
        ),
        page.getByRole("button", { name: "Tell Avery Admin" }).click(),
      ]);
      expect(answer.status()).toBe(303);
      await expect(page).toHaveURL(`${secretPath}#cant`);
      await expect(page.getByRole("status")).toContainText(
        "Avery Admin was told. You are still asked until someone else is.",
      );
      const listed = await requesterApi.get<Page<{ body: string; channel: string }>>(
        `/api/v1/comments?case_id=${driven.caseId}&replies=true`,
      );
      expect(listed.items.find((c) => c.body.endsWith(why))?.body).toMatch(
        /^@\[Avery Admin\]\(actor:[0-9a-f-]+\) Approval: I can't do this\. Away until Monday /,
      );
    });

    await test.step("approve with a reason", async () => {
      const approve = page.getByRole("button", { name: "Approve", exact: true });
      await page.getByLabel("Reason").fill(rationale);
      const posted = () =>
        page.waitForResponse(
          (r) =>
            r.request().method() === "POST" && new URL(r.url()).pathname === `${secretPath}/decide`,
        );
      // The fixture model finds concerns on this quote: the first press records nothing and names
      // them again, and one more approves, the reason kept (clarity critique, decider).
      const [held] = await Promise.all([posted(), approve.click()]);
      expect(held.status()).toBe(409);
      await expect(
        page.getByRole("alert").filter({ hasText: /Approve with \d+ concerns?\?/ }),
      ).toBeVisible();
      await expect(page.getByLabel("Reason")).toHaveValue(rationale);
      const [answer] = await Promise.all([
        posted(),
        page.getByRole("button", { name: "Approve anyway" }).click(),
      ]);
      // Recorded, the post sends the browser on to the page after it, so a reload sends nothing.
      expect(answer.status()).toBe(303);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(
        page.getByText(`Purchase request, Case ${driven.caseNumber}.`, { exact: false }),
      ).toBeVisible();
      await expect(page.getByRole("status")).toContainText("Decision recorded");
      await expect(page.getByRole("status")).toContainText(/You chose Approve on \d+ \w+ \d{4}\./);
      await expect(page.getByText(rationale)).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    });

    await test.step("the decision is on the record, made by email", async () => {
      const decides = await approvalDecides();
      expect(decides).toHaveLength(1);
      const entry = decides[0] as HistoryEntry;
      expect(entry.channel).toBe("email");
      expect(entry.actor_id).toBe(approverId);
      expect(entry.milestones_after).toContain("approved");

      const now = await requesterApi.get<CaseDetail>(casePath);
      expect(now.case.final_state).toBe("approved");
      const decision = now.decisions.find((d) => d.requirement_id === "approval");
      expect(decision).toMatchObject({
        outcome: "Approve",
        actor_id: approverId,
        channel: "email",
        rationale,
      });
    });

    await test.step("a used link decides nothing more", async () => {
      const used = await page.goto(link);
      expect(used?.status()).toBe(410);
      // A used link that recorded the person's decision leads with it (quality api D-1).
      await expect(page.getByRole("status").getByText("Your decision was recorded")).toBeVisible();
      await expect(page.getByText(/You chose Approve on/).first()).toBeVisible();
      for (const outcome of outcomes) {
        await expect(page.getByRole("button", { name: outcome, exact: true })).toHaveCount(0);
      }

      // A replayed form post from the same site, as a second tap or a resubmitted page would send,
      // is refused and reads as the used link does.
      const replay = await page.request.post(`${link}/decide`, {
        form: { outcome: "Reject" },
        headers: { origin },
        maxRedirects: 0,
      });
      expect(replay.status()).toBe(409);
      expect(await replay.text()).toContain("Your decision was recorded");
      expect(await approvalDecides()).toHaveLength(1);
    });
  } finally {
    for (const ctx of contexts) await ctx.dispose();
  }
});
