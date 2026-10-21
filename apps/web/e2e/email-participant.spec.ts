import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import { magicLink, message, search } from "./support/mailpit.ts";
import { scanStatic } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { cleanUp, grantRole } from "./support/projects.ts";
import { addFile } from "./support/purchase.ts";
import {
  addOnPage,
  awardedSubaward,
  emailTo,
  returnQuarter1,
  subawardIntake,
} from "./support/subaward.ts";

/**
 * An External Participant acts from her emailed link on a phone with JavaScript off (2;
 * docs/external-participants-plan.md, EP2 and EP3; Acceptance 3): Avery Admin invites Dana Reyes on
 * her Party's page, the installed Subaward monitoring template's awarded subaward asks her for
 * Quarter 1 reports once that quarter has ended, and she adds both and submits them from the page its email opens;
 * Rowan Reviewer's Quarter 1 review returns them asking for the performance report again, and she
 * replaces it and submits from the second. Her pages show what was asked of her and nothing else.
 * Runs in the phone-no-js project.
 */
const choice = (option_id: string) => ({ option_id });

/** What none of her pages may hold: a fact, another requirement, a heading of the Member's page, a Member but the inviter and the returner. */
const absent = [
  "120,000",
  "240,000",
  "Amount obligated",
  "Exclusion check",
  "Risk assessment",
  "Quarter 1 review",
  "Quarter 2 reports",
  "Subaward agreement",
  ">Evidence<",
  ">Comments<",
  "Riley Requester",
  "Ada Approver",
  "signed in",
];

test("an external participant adds her reports and submits from her emailed pages with JavaScript off", async ({
  page,
  browser,
  person,
  origin,
}) => {
  test.setTimeout(240_000);
  const mailpitUrl = requireService("MAILPIT_URL");
  test.skip(!mailpitUrl, "MAILPIT_URL is not set, so there is no inbox to read the email from.");
  const inbox = mailpitUrl as string;
  const run = runMarker();
  const admin = await person("admin");
  const reviewer = await person("reviewer");
  const approver = await person("approver");
  const calls = api(admin.ctx);
  const org = (await calls.get<{ organization: { name: string } }>("/api/v1/whoami")).organization
    .name;
  const dana = `dana-${run}@ferncliff.example`;
  const partyName = `Ferncliff Housing Alliance ${run}`;
  const project = await calls.post<{ id: string; slug: string }>("/api/v1/projects", {
    name: `Participant ${run}`,
  });
  let casePath: string | undefined;
  try {
    /** A party's record, by name. */
    const partyNamed = async (name: string) =>
      calls.post<{ id: string }>("/api/v1/records", {
        object_id: (
          await calls.get<ListPage<{ id: string; slug: string }>>("/api/v1/objects?limit=200")
        ).items.find((o) => o.slug === "party")?.id,
        values: { name, kind: choice("organization") },
      });
    const party =
      await test.step("a project asks a party's people, and the party is made", async () => {
        await calls.post(`/api/v1/projects/${project.id}/enable-template`, {
          template: "subaward-monitoring",
        });
        await grantRole(admin.ctx, "reviewer@example.com", "Grants manager", project.id);
        await grantRole(admin.ctx, "approver@example.com", "Finance director", project.id);
        return partyNamed(partyName);
      });

    await test.step("Avery invites Dana on the party's page", async () => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        javaScriptEnabled: true,
        isMobile: false,
        hasTouch: false,
      });
      try {
        await context.addCookies((await admin.ctx.storageState()).cookies);
        const avery = await context.newPage();
        await avery.goto(`/projects/${project.slug}/objects/party/records/${party.id}`);
        const people = avery.getByRole("region", { name: /^People/ });
        await expect(people).toContainText("No one is invited.", { timeout: 30_000 });
        await people.getByRole("button", { name: "Invite" }).click();
        await people.getByRole("textbox", { name: "Name" }).fill("Dana Reyes");
        await people.getByRole("textbox", { name: "Email" }).fill(dana);
        await people.getByRole("button", { name: "Invite" }).click();
        await expect(people.getByRole("listitem")).toContainText(`Dana Reyes${dana} · Invited`);
        await expect(people.getByRole("listitem")).toContainText(/by Avery Admin$/);
      } finally {
        await context.close();
      }
    });

    const processId = (
      await calls.get<ListPage<{ id: string; slug: string }>>(
        `/api/v1/projects/${project.id}/processes?limit=200`,
      )
    ).items.find((p) => p.slug === "subaward-monitoring")?.id;
    /** A case about `partyId`, started by Avery, so Rowan may review it, and its path. */
    const start = async (partyId: string) => {
      const started = await api(admin.ctx).post<{ case: { id: string; number: number } }>(
        `/api/v1/projects/${project.id}/cases`,
        { process_id: processId, intake_values: subawardIntake(partyId) },
      );
      return { ...started.case, path: `/api/v1/projects/${project.id}/cases/${started.case.id}` };
    };
    /** A member's agreement added to a case as Avery, toward no requirement, by its evidence id. */
    const agreement = async (path: string) => {
      const ids = async () =>
        (await calls.get<ListPage<{ id: string }>>(`${path}/evidence?limit=200`)).items.map(
          (e) => e.id,
        );
      const before = await ids();
      await addFile({
        requester: admin.ctx,
        baseURL: origin,
        projectId: project.id,
        casePath: path,
        type: "subaward-agreement",
        name: `Agreement ${run}`,
        fileName: `agreement-${run}.txt`,
        contentType: "text/plain",
        bytes: Buffer.from(`The subaward agreement for the end-to-end run ${run}.\n`),
      });
      return (await ids()).find((id) => !before.includes(id)) as string;
    };
    const started = await awardedSubaward({
      starter: admin.ctx,
      reviewer: reviewer.ctx,
      approver: approver.ctx,
      baseURL: origin,
      projectId: project.id,
      partyId: party.id,
      marker: run,
    });
    casePath = started.path;
    const caseLine = `Subaward monitoring, Case ${started.number}`;
    const subject = `${org} asks for Quarter 1 reports`;
    /** Her page holds none of what it may not, and passes axe in light and dark at 390 px. */
    const judged = async (shown: Page) => {
      const html = await shown.content();
      expect(absent.filter((word) => html.includes(word))).toEqual([]);
      await scanStatic(browser, html);
    };
    const needed = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Asked for", exact: true }) });
    const add = (file: string, type?: string) => addOnPage(page, file, run, type);

    const first =
      await test.step("an email to Dana from the organization for the quarter that has ended, introducing her", async () => {
        const sent = await emailTo(inbox, dana, subject);
        expect(sent.From.Name).toBe(`${org} via OfRecord`);
        await expect
          .poll(async () => (await search(inbox, `to:${dana}`)).map((m) => m.Subject).sort(), {
            message: "one email, the later quarters waiting for their ends",
            ...pollOptions,
          })
          .toEqual([`${org} asks for Quarter 1 reports`]);
        const all = await Promise.all(
          (await search(inbox, `to:${dana}`)).map((m) => message(inbox, m.ID)),
        );
        const introduced = `Avery Admin at ${org} added you as a contact for ${partyName}.`;
        expect(all.filter((m) => m.Text.includes(introduced))).toHaveLength(1);
        const link = magicLink(sent.Text);
        expect(link, "the email carries her link").toBeTruthy();
        return link as string;
      });

    await test.step("her page asks for the reports, unticked, with Submit", async () => {
      expect(page.viewportSize()?.width).toBe(390);
      expect((await page.goto(first))?.status()).toBe(200);
      const html = await page.content();
      const parts = [
        `For Dana Reyes · Not you? Close this page.`,
        `${org} asks ${partyName} for Quarter 1 reports.</h1>`,
        caseLine,
        "Add the quarter's financial report and performance report, then submit.",
        "Asked for",
        "Add file",
        "Add the financial report and performance report above, then Submit.",
        ">Note</label>",
        ">Submit</span></button>",
        `Avery Admin at ${org} added you for ${partyName}.`,
        "This link works once",
      ];
      const at = parts.map((part) => [part, html.indexOf(part)] as const);
      expect(at.filter(([, i]) => i < 0)).toEqual([]);
      expect(at.map(([part]) => part)).toEqual(
        [...at].sort((a, b) => a[1] - b[1]).map(([part]) => part),
      );
      await expect(needed.getByText(", still needed")).toHaveCount(2);
      await expect(page.getByText("Everything asked for is here.")).toHaveCount(0);
      const submit = await page.getByRole("button", { name: "Submit" }).boundingBox();
      expect(submit?.y, "Submit's distance from the top").toBeGreaterThan(0);
      // The note comes before Submit, in Tab order as on screen, so nothing typed is left behind.
      await page.getByLabel("Note").focus();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "Submit" })).toBeFocused();
      await judged(page);
    });

    await test.step("she adds both reports, each ticking its line, and the page says it is ready", async () => {
      await add("financial.pdf", "Financial report");
      await expect(needed.getByText(", still needed")).toHaveCount(1);
      await expect(needed).toContainText("financial.pdf");
      await expect(page.getByLabel("What is it?")).toHaveCount(0);
      await add("performance.pdf");
      await expect(needed.getByText(", added")).toHaveCount(2);
      await expect(
        page.getByText(`Everything asked for is here. Submit sends it to ${org}.`),
      ).toBeVisible();
      await judged(page);
    });

    await test.step("she submits, and the page says it was sent", async () => {
      await page.getByLabel("Note").fill(`Both reports ${run}.`);
      await page.getByRole("button", { name: "Submit" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sent");
      await expect(page.getByText(/^You chose Submit on /)).toHaveCount(0);
      await expect(
        page.getByText(`${org} looks at it next. If it needs more, you will get a new email.`),
      ).toBeVisible();
      await expect(page.getByText("Thank you. You can close this page.")).toBeVisible();
      await judged(page);
    });

    const second =
      await test.step("Rowan returns it with an ask, and a second email comes", async () => {
        await returnQuarter1(reviewer.ctx, casePath as string);
        const link = magicLink((await emailTo(inbox, dana, subject, 2)).Text);
        expect(link).toBeTruthy();
        expect(link).not.toBe(first);
        return link as string;
      });

    await test.step("with a member signed in here, the new page shows the ask, her two files, and the report asked for again", async () => {
      // Ada Approver, whom no page of hers names.
      await page.context().addCookies((await approver.ctx.storageState()).cookies);
      expect((await page.goto(second))?.status()).toBe(200);
      await expect(page.getByText("The performance report covers July only.")).toBeVisible();
      await expect(page.getByText("Send a performance report for the whole quarter")).toBeVisible();
      await expect(needed).toContainText("financial.pdf");
      await expect(needed).toContainText("performance.pdf");
      // The report asked for again is open, and the form sends that type.
      await expect(needed.getByText("Performance report, still needed")).toHaveCount(1);
      await expect(page.locator('[name="document_type_slug"]')).toHaveValue("performance-report");
      await expect(page.getByText("Everything asked for is here.")).toHaveCount(0);
      await judged(page);
      // Only a file she added downloads: not a member's on her case, nor one on another party's.
      const href = (await page
        .getByRole("link", { name: "financial.pdf" })
        .getAttribute("href")) as string;
      const elsewhere = await start((await partyNamed(`Marrow Hill Senior Services ${run}`)).id);
      for (const id of [await agreement(casePath as string), await agreement(elsewhere.path)]) {
        const url = `${href.slice(0, href.lastIndexOf("/"))}/${id}`;
        expect((await page.request.get(url, { maxRedirects: 0 })).status()).toBe(404);
      }
      // What the page shows the decision citing, before the press.
      const shownIds = await page
        .locator('#decision input[type="hidden"][name="evidence_id"]')
        .evaluateAll((inputs) => inputs.map((i) => (i as HTMLInputElement).value));
      // One press: the file chosen goes with Submit, as DocuSign's Finish takes what was filled.
      await page.locator('input[type="file"]').setInputFiles({
        name: "performance-whole-quarter.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(`%PDF-1.4 performance-whole-quarter.pdf ${run}`),
      });
      await page.getByRole("button", { name: "Submit" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sent");
      // The file went with Submit, a new version of her performance report, which Submit cites.
      const sent = await api(reviewer.ctx).get<CaseDetail>(casePath as string);
      const whole = sent.evidence.find((e) => e.original_name === "performance-whole-quarter.pdf");
      expect(whole, "the file chosen was added").toBeDefined();
      const q1 = sent.decisions.filter((d) => d.requirement_id === "q1-reports").at(-1);
      // Exactly what was shown, less the report it replaced, plus it.
      expect(q1?.evidence_ids).toEqual([
        ...shownIds.filter((id) => id !== whole?.supersedes_evidence_id),
        whole?.id,
      ]);
    });

    await test.step("the first link answers that it was used", async () => {
      const path = new URL(first).pathname;
      expect((await page.request.get(path)).status()).toBe(410);
      const post = await page.request.post(`${path}/decide`, {
        headers: { origin },
        form: { outcome: "Submit" },
      });
      expect(post.status()).toBe(409);
    });
  } finally {
    await cleanUp(admin.ctx, casePath, project.slug);
  }
});
