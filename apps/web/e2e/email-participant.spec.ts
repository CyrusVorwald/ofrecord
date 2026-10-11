import type { ProcessDefinition } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import { type MailpitMessage, magicLink, message, search } from "./support/mailpit.ts";
import { scanStatic } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { cleanUp, grantRole, saveDefinition } from "./support/projects.ts";
import { addFile } from "./support/purchase.ts";

/**
 * An External Participant acts from her emailed link on a phone with JavaScript off (2;
 * docs/external-participants-plan.md, EP2; Acceptance 3): Avery Admin invites Dana Reyes on her
 * Party's page, a case asks her for its quarter's reports, and she adds both and submits from the
 * page her one email opens; Rowan Reviewer returns it asking for the performance report again, and
 * she replaces it and submits from the second. Her pages show what was asked of her and nothing
 * else. Runs in the phone-no-js project.
 */
const REPORTS = "determination";
const REVIEW = "exclusion";
const usd = (amount: string) => ({ amount, currency: "USD" });
const choice = (option_id: string) => ({ option_id });

/** The subaward's intake for the Party, its facts what her pages must never show. */
const intake = (partyId: string) => ({
  party: { record_id: partyId },
  federal_award_date: "2026-06-01",
  period_of_performance_start: "2026-07-01",
  period_of_performance_end: "2027-06-30",
  budget_period_start: "2026-07-01",
  budget_period_end: "2027-06-30",
  amount_obligated: usd("120000"),
  total_obligated: usd("120000"),
  total_committed: usd("240000"),
  latest_audit: choice("clean"),
  repeat_finding: choice("no"),
  fraud_indicators: choice("no"),
  open_corrective_action: choice("no"),
  prior_experience: choice("same"),
  new_personnel_or_systems: choice("no"),
  federal_monitoring: choice("none known"),
});

/** Quarter 2 reports asked of the Party's people, and the Exclusion check able to return it with asks. */
const asking = (current: ProcessDefinition): ProcessDefinition => ({
  ...current,
  requirements: current.requirements.map((r) =>
    r.id === REPORTS
      ? {
          ...r,
          name: "Quarter 2 reports",
          kind: "submission",
          description: "Add the quarter's financial report and performance report, then submit.",
          assignment: { partyAttribute: "party" },
          requires: { documents: [{ type: "financial-report" }, { type: "performance-report" }] },
          outcomes: [{ name: "Submit", effect: "satisfies" }],
        }
      : r.id === REVIEW
        ? {
            ...r,
            enforcement: "standard",
            requires: { documents: [] },
            outcomes: [
              ...(r.outcomes ?? []),
              { name: "Return", effect: "returns", returns: [REPORTS] },
            ],
          }
        : r,
  ),
});

/** What none of her pages may hold: a fact, another requirement, a heading of the Member's page, a Member but the inviter and the returner. */
const absent = [
  "120,000",
  "240,000",
  "Amount obligated",
  "Exclusion check",
  "Risk assessment",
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
        await saveDefinition(admin.ctx, project.id, "subaward-monitoring", asking);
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
    /** A case about `partyId`, started by Rowan, and its path. */
    const start = async (partyId: string) => {
      const started = await api(reviewer.ctx).post<{ case: { id: string; number: number } }>(
        `/api/v1/projects/${project.id}/cases`,
        { process_id: processId, intake_values: intake(partyId) },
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
    const started = await start(party.id);
    casePath = started.path;
    const caseLine = `Subaward monitoring, Case ${started.number}`;

    /** The newest of `count` emails to Dana, once Mailpit holds them. */
    const email = async (count: number): Promise<MailpitMessage> => {
      let found: { ID: string }[] = [];
      await expect
        .poll(
          async () => {
            found = await search(inbox, `to:${dana}`);
            return found.length;
          },
          { message: `${count} emails to Dana`, ...pollOptions },
        )
        .toBe(count);
      // Mailpit lists the newest first.
      return message(inbox, (found[0] as { ID: string }).ID);
    };
    /** Her page holds none of what it may not, and passes axe in light and dark at 390 px. */
    const judged = async (shown: Page) => {
      const html = await shown.content();
      expect(absent.filter((word) => html.includes(word))).toEqual([]);
      await scanStatic(browser, html);
    };
    const needed = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Asked for", exact: true }) });
    const add = async (file: string, type?: string) => {
      if (type) await page.getByLabel("What is it?").selectOption({ label: type });
      await page.locator('input[type="file"]').setInputFiles({
        name: file,
        mimeType: "application/pdf",
        buffer: Buffer.from(`%PDF-1.4 ${file} ${run}`),
      });
      await page.getByRole("button", { name: "Add file" }).click();
      await expect(page.getByRole("status")).toContainText("File added");
    };

    const first =
      await test.step("one email to Dana from the organization, with the link", async () => {
        const sent = await email(1);
        expect(sent.From.Name).toBe(`${org} via OfRecord`);
        expect(sent.Subject).toBe(`${org} asks for Quarter 2 reports`);
        expect(sent.Text).toContain(
          `Avery Admin at ${org} added you as a contact for ${partyName}.`,
        );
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
        `${org} asks ${partyName} for Quarter 2 reports.</h1>`,
        caseLine,
        "Add the quarter's financial report and performance report, then submit.",
        "Asked for",
        "Add file",
        ">Submit</button>",
        ">Note</label>",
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
        await api(reviewer.ctx).post(`${casePath}/decide`, {
          requirement_id: REVIEW,
          outcome: "Return",
          rationale: "The performance report covers July only.",
          asks: [
            { about: { document: "performance-report" }, origin: "named" },
            {
              about: { other: true },
              origin: "named",
              text: "Send a performance report for the whole quarter",
            },
          ],
        });
        const link = magicLink((await email(2)).Text);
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
      await add("performance-whole-quarter.pdf");
      await expect(needed.getByText(", still needed")).toHaveCount(0);
      await expect(
        page.getByText(`Everything asked for is here. Submit sends it to ${org}.`),
      ).toBeVisible();
      await page.getByRole("button", { name: "Submit" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sent");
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
