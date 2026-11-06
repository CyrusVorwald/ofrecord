import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import { magicLink, message, search } from "./support/mailpit.ts";
import { scanStatic } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { cleanUp } from "./support/projects.ts";
import { addFile } from "./support/purchase.ts";
import { actAs } from "./support/session.ts";
import {
  addOnPage,
  emailTo,
  inboxOrSkip,
  onDesktop,
  participantSubject,
  returnQuarter1,
  subawardIntake,
  subawardProject,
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
  const inbox = inboxOrSkip();
  const run = runMarker();
  const made = await subawardProject(person, `Participant ${run}`);
  const { admin, reviewer, approver, calls, org, project, partyNamed } = made;
  const dana = `dana-${run}@ferncliff.example`;
  const partyName = `Ferncliff Housing Alliance ${run}`;
  let casePath: string | undefined;
  try {
    const party =
      await test.step("a project asks a party's people, and the party is made", async () => {
        await made.enable();
        return partyNamed(partyName);
      });

    await test.step("Avery invites Dana on the party's page", async () => {
      await onDesktop(browser, admin, async (avery) => {
        await avery.goto(`/projects/${project.slug}/objects/party/records/${party.id}`);
        const people = avery.getByRole("region", { name: /^People/ });
        await expect(people).toContainText("No one is invited.", { timeout: 30_000 });
        await people.getByRole("button", { name: "Invite" }).click();
        // Invite opens a dialog over the page (wave 7, CT-3).
        const invite = avery.getByRole("dialog", { name: "Invite someone" });
        await invite.getByRole("textbox", { name: "Name" }).fill("Dana Reyes");
        await invite.getByRole("textbox", { name: "Email" }).fill(dana);
        await invite.getByRole("button", { name: "Invite" }).click();
        await expect(people.getByRole("listitem")).toContainText(`Dana Reyes${dana} · Invited`);
        await expect(people.getByRole("listitem")).toContainText(/by Avery Admin$/);
      });
    });

    const processId = await made.processId();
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
    const started = await made.award(party.id, run, origin);
    casePath = started.path;
    const caseLine = `Subaward monitoring, Case ${started.number}`;
    // The act, the ask, her Party, and the day lead; who asks is who it is from (outside O1).
    const subject = participantSubject(
      { act: "Submit", requirement: "Quarter 1 reports" },
      partyName,
    );
    const thread = participantSubject(
      { act: "Submit", requirement: "Quarter 1 reports" },
      partyName,
      "any",
    );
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
          .poll(async () => (await search(inbox, `to:${dana}`)).map((m) => m.Subject), {
            message: "one email, the later quarters waiting for their ends",
            ...pollOptions,
          })
          .toEqual([expect.stringMatching(subject)]);
        // What is still needed, and the day, in plain words; no rule to work out (O3, O4).
        expect(sent.Text).toContain("Still needed: financial report and performance report.");
        expect(sent.Text).toMatch(/Due \w+day \d+ \w+ \d{4}\./);
        // The preview line carries the deadline as it stands, since later mail keeps the subject (S5).
        expect(sent.HTML).toMatch(
          /Still needed: financial report and performance report\. Due \w+day \d+ \w+ \d{4}\. No account needed\./,
        );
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
      expect((await page.goto(first))?.status()).toBe(200);
      // What she reads, top to bottom.
      const inOrder = [
        page.getByText(/^For Dana Reyes · Not you\?/),
        page.getByRole("heading", {
          level: 1,
          name: `${org} asks ${partyName} for Quarter 1 reports.`,
        }),
        page.getByText(caseLine, { exact: true }),
        page.getByText("Add the quarter's financial report and performance report, then submit."),
        page.getByText("Asked for", { exact: true }),
        page.locator('input[name="file[financial-report]"]'),
        page.locator('input[name="file[performance-report]"]'),
        page.getByText("Add the financial report and performance report above, then Submit."),
        page.getByLabel("Note"),
        page.getByRole("button", { name: "Submit", exact: true }),
        page.getByText(`Avery Admin at ${org} added you for ${partyName}.`),
        page.getByText(/^You can send this from this link until/),
      ];
      const tops: number[] = [];
      for (const [i, part] of inOrder.entries()) {
        const box = await part.boundingBox();
        expect(box, `part ${i + 1} of the page is shown`).toBeTruthy();
        tops.push(box?.y ?? 0);
      }
      expect(tops).toEqual([...tops].sort((x, y) => x - y));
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

    await test.step("she chooses both reports, one per row, and submits once; the page says it was sent", async () => {
      // One file field per asked document, no "What is it?", and no Add file (outside slice B).
      await expect(page.getByLabel("What is it?")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Add file" })).toHaveCount(0);
      await add("financial.pdf", "Financial report");
      await add("performance.pdf", "Performance report");
      await page.getByLabel("Note").fill(`Both reports ${run}.`);
      await page.getByRole("button", { name: "Submit" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sent");
      // The page after names each file she sent (O13).
      await expect(page.getByText("financial.pdf")).toBeVisible();
      await expect(page.getByText("performance.pdf")).toBeVisible();
      await expect(page.getByText(/^You chose Submit on /)).toHaveCount(0);
      await expect(
        page.getByText(`${org} looks at it next. If it needs more, you will get a new email.`),
      ).toBeVisible();
      await expect(page.getByText("Thank you. You can close this page.")).toBeVisible();
      await judged(page);
    });

    await test.step("a receipt follows in the same thread, naming her files and note, with no link (O21)", async () => {
      const receipt = await emailTo(inbox, dana, /^Re: Submit: Quarter 1 reports for /);
      expect(receipt.Text).toContain(`${org} received your Quarter 1 reports.`);
      expect(receipt.Text).toContain("- financial.pdf");
      expect(receipt.Text).toContain("- performance.pdf");
      expect(receipt.Text).toContain(`- Your note: Both reports ${run}.`);
      expect(magicLink(receipt.Text)).toBeUndefined();
    });

    const second =
      await test.step("Rowan returns it with an ask, and a second email comes", async () => {
        await returnQuarter1(reviewer.ctx, casePath as string);
        // The first, her receipt, and the Return, one thread; the Return says why and what to fix (O2).
        const back = await emailTo(inbox, dana, thread, 3);
        expect(back.Subject).toMatch(/^Re: Submit: Quarter 1 reports for /);
        expect(back.Text).toContain("> The performance report covers July only.");
        expect(back.Text).toContain("What to fix:");
        const link = magicLink(back.Text);
        expect(link).toBeTruthy();
        expect(link).not.toBe(first);
        return link as string;
      });

    await test.step("with a member signed in here, the new page shows the ask, her two files, and the report asked for again", async () => {
      // Ada Approver, whom no page of hers names.
      await actAs(page, approver);
      expect((await page.goto(second))?.status()).toBe(200);
      await expect(page.getByText("The performance report covers July only.")).toBeVisible();
      await expect(page.getByText("Send a performance report for the whole quarter")).toBeVisible();
      await expect(needed).toContainText("financial.pdf");
      await expect(needed).toContainText("performance.pdf");
      // The file sent back is struck with its day, its row asks to replace it, and the author's
      // description gives way to the Return's reason (ET-10, O10).
      await expect(needed.locator("del")).toContainText("performance.pdf");
      await expect(needed.getByText(/^Sent back \d+ \w+ \d{4}$/)).toHaveCount(1);
      await expect(
        page.getByText("Replace the performance report", { exact: false }).first(),
      ).toBeVisible();
      await expect(
        page.getByText("Add the quarter's financial report and performance report, then submit."),
      ).toHaveCount(0);
      // The report asked for again is open, its row taking the new file.
      await expect(needed.getByText("Performance report, still needed")).toHaveCount(1);
      await expect(page.locator('input[name="file[performance-report]"]')).toHaveCount(1);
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
      // Submit with nothing new is refused: the file sent back cannot answer its own ask (O8).
      await page.getByRole("button", { name: "Submit" }).click();
      // Said as what to add, at the files, never the step's "not ready for Submit" (clarity critique).
      await expect(page.getByText("Add a new performance report.").first()).toBeVisible();
      await expect(page.getByText(/is not ready for Submit/)).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Sent");
      await expect(needed.getByText("Performance report, still needed")).toHaveCount(1);
      await judged(page);
      // What the page shows the decision citing, before the press.
      const shownIds = await page
        .locator('#decision input[type="hidden"][name="evidence_id"]')
        .evaluateAll((inputs) => inputs.map((i) => (i as HTMLInputElement).value));
      // One press: the file chosen goes with Submit, as DocuSign's Finish takes what was filled.
      await page.locator('input[name="file[performance-report]"]').setInputFiles({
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
      const used = await page.request.get(path);
      expect(used.status()).toBe(410);
      // In her words, where it stands, and no new link while nothing needs her (O21, O22).
      const said = await used.text();
      expect(said).toContain("You sent Quarter 1 reports on");
      expect(said).toContain("is looking at it.");
      expect(said).not.toContain("/resend");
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
