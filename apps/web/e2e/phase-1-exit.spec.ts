import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";
import type { AuditBundle } from "@ofrecord/schemas";
import { type APIRequestContext, devices, type Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { message, search } from "./support/mailpit.ts";
import { pollOptions } from "./support/poll.ts";
import { type CaseRead, submitDocuments } from "./support/purchase.ts";
import { signedInPage, signIn } from "./support/session.ts";

/**
 * The Phase 1 exit (docs/phase-1-plan.md): a new Organization enables the purchase request template
 * and runs a purchase request through to an audit package without an engineer. One walk on the
 * desktop, chaining what organization-setup, start-case, case-page, email-approve, and
 * audit-package prove apart. The approver's phone is a context of its own, 390 px with JavaScript
 * off, since a test cannot hand its state to another project. An organization has no delete, so
 * each run adds one, `exit-<marker>`, to the database and leaves the seeded `example` alone.
 */

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const run = promisify(execFile);

/** One file of a ZIP, read through its central directory, as the package's writer lays it out. */
function zipEntry(zip: Buffer, path: string): Buffer {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const nameLength = zip.readUInt16LE(at + 28);
    const offset = zip.readUInt32LE(at + 42);
    if (zip.toString("utf8", at + 46, at + 46 + nameLength) === path) {
      const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
      const body = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      return zip.readUInt16LE(at + 10) === 8 ? inflateRawSync(body) : body;
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`The package holds no ${path}.`);
}

test("a new organization runs a purchase request through to an audit package", async ({
  page,
  browser,
  playwright,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const databaseUrl = requireService("DATABASE_URL");
  const mailpitUrl = requireService("MAILPIT_URL");
  test.skip(!databaseUrl || !mailpitUrl, "The walk needs DATABASE_URL and MAILPIT_URL.");
  const inbox = mailpitUrl as string;
  const origin = new URL(baseURL as string).origin;
  const runMarker = marker();
  const slug = `exit-${runMarker}`;
  const name = `Exit ${runMarker}`;
  const vendor = `Northwind ${runMarker}`;
  const opened: APIRequestContext[] = [];
  const as = async (username: string) => {
    await page.context().clearCookies();
    const person = await signedInPage({ playwright, page, baseURL: origin }, username, slug);
    opened.push(person.ctx);
    return person;
  };
  /** The one message to `address` this run sent, by its subject. */
  const mailTo = async (address: string, subject: string) => {
    await expect
      .poll(async () => (await search(inbox, `to:${address} ${runMarker}`)).map((m) => m.Subject), {
        message: `${subject} to ${address}`,
        ...pollOptions,
      })
      .toContain(subject);
  };
  const main = page.getByRole("navigation", { name: "Main" });
  const settings = page.getByRole("navigation", { name: "Settings" });

  try {
    await test.step("an operator creates the organization", async () => {
      const { stdout } = await run(
        process.execPath,
        [
          "apps/api/src/create-organization.ts",
          ...["--slug", slug, "--name", name],
          ...["--admin-email", "admin@example.com", "--admin-name", "Avery Admin"],
        ],
        { cwd: repoRoot, env: process.env },
      );
      expect(stdout).toContain(`created organization ${slug}`);
      await mailTo("admin@example.com", `Join ${name} on OfRecord`);
      const admin = await as("admin");
      expect(admin.memberEmail).toBe("admin@example.com");
    });

    await test.step("the administrator's first screen leads to a first project", async () => {
      await page.goto("/");
      await expect(page.getByText("No open projects")).toBeVisible();
      await page.getByRole("link", { name: "New project" }).click();
      await expect(page).toHaveURL("/settings/projects");
      const form = page.getByRole("form", { name: "New project" });
      await form.getByRole("textbox", { name: "Name" }).fill("Purchasing");
      await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue("purchasing");
      await form.getByRole("button", { name: "Create project" }).click();
      await expect(page).toHaveURL("/settings/projects/purchasing");
      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toHaveText("Purchasing");
      await expect(heading).toBeFocused();
    });

    await test.step("the administrator enables the purchase request template", async () => {
      const purchase = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("heading", { name: "Purchase request", level: 3 }) });
      await purchase.getByRole("button", { name: "Enable" }).click();
      await expect(purchase).toContainText("Enabled");
      await expect(purchase.getByRole("heading", { name: "Verification report" })).toBeFocused();
      await expect(purchase).toContainText("Every approved case passes Legal review.");
    });

    await test.step("the administrator invites the requester, the reviewer, and the approver", async () => {
      await settings.getByRole("link", { name: "Members" }).click();
      await expect(page).toHaveURL("/settings/members");
      const invite = async (email: string, person: string, role: string) => {
        await page.getByRole("button", { name: "Invite" }).click();
        const form = page.getByRole("form", { name: "Invite a member" });
        await form.getByRole("textbox", { name: "Email" }).fill(email);
        await form.getByRole("textbox", { name: "Name" }).fill(person);
        await form.getByRole("combobox", { name: "Role" }).selectOption({ label: role });
        await form.getByRole("combobox", { name: "Where" }).selectOption({ label: "Purchasing" });
        await form.getByRole("button", { name: "Invite" }).click();
        const row = page.locator('li[id^="member-"]').filter({ hasText: email });
        await expect(row).toBeFocused();
        await expect(row).toContainText("Invited");
        await expect(row).toContainText(`${role} in Purchasing`);
        return row;
      };
      await invite("requester@example.com", "Riley Requester", "Requester");
      await invite("approver@example.com", "Ada Approver", "Approver");
      const reviewer = await invite("reviewer@example.com", "Rowan Reviewer", "Finance");
      await reviewer.getByRole("button", { name: "Grant a role to Rowan Reviewer" }).click();
      const grant = reviewer.getByRole("form", { name: "Grant a role to Rowan Reviewer" });
      await grant.getByRole("combobox", { name: "Role" }).selectOption({ label: "Legal" });
      await grant.getByRole("combobox", { name: "Where" }).selectOption({ label: "Purchasing" });
      await grant.getByRole("button", { name: "Grant" }).click();
      await expect(reviewer).toContainText("Legal in Purchasing");
      await expect(reviewer).toContainText("Finance in Purchasing");
      for (const address of ["requester", "approver", "reviewer"]) {
        await mailTo(`${address}@example.com`, `Avery Admin invited you to ${name}`);
      }
    });

    const started =
      await test.step("the requester starts a case and adds its documents", async () => {
        const requester = await as("requester");
        expect(requester.memberEmail).toBe("requester@example.com");
        await page.goto("/work");
        await main.getByRole("link", { name: "Cases" }).click();
        await expect(page).toHaveURL(/\/projects\/purchasing\/cases(\?|$)/);
        await page.locator("header").getByRole("link", { name: "New case" }).click();
        await expect(page.getByRole("textbox", { name: "Amount" })).toBeFocused();
        await page.getByRole("textbox", { name: "Amount" }).fill("30,000.00");
        await page.getByRole("textbox", { name: "Vendor" }).fill(vendor);
        await page
          .getByRole("textbox", { name: "Reason for the purchase" })
          .fill(`Laptops ${runMarker}`);
        await page.getByRole("button", { name: "Start case" }).click();
        await expect(page).toHaveURL(/\/projects\/purchasing\/cases\/[0-9a-f-]{36}$/);
        await expect(page.getByRole("heading", { level: 1, name: vendor })).toBeVisible();

        const caseId = page.url().split("/").pop() as string;
        const projects = await api(requester.ctx).get<{ items: { id: string }[] }>(
          "/api/v1/projects?limit=200",
        );
        expect(projects.items).toHaveLength(1);
        const projectId = (projects.items[0] as { id: string }).id;
        const casePath = `/api/v1/projects/${projectId}/cases/${caseId}`;
        await submitDocuments({
          requester: requester.ctx,
          marker: runMarker,
          baseURL: origin,
          projectId,
          casePath,
        });
        const read = await api(requester.ctx).get<CaseRead>(casePath);
        return { requester, caseId, casePath, caseNumber: read.case.number };
      });

    const people =
      await test.step("the reviewer decides Finance in the web and Legal through the API", async () => {
        // The approver takes their invitation first, as they would from its email.
        const approver = await signIn(playwright, origin, slug, "approver");
        await approver.ctx.dispose();
        const reviewer = await as("reviewer");
        await page.goto(`/projects/purchasing/cases/${started.caseId}?requirement=budget`);
        const approve = page.getByRole("button", { name: "Approve", exact: true });
        await expect(approve).toHaveAccessibleDescription(/\S/);
        const [answer] = await Promise.all([
          page.waitForResponse(
            (r) => /\/decide$/.test(new URL(r.url()).pathname) && !r.url().includes("dry_run"),
          ),
          approve.click(),
        ]);
        expect(answer.ok(), `deciding Finance answered ${answer.status()}`).toBe(true);
        await expect(approve).toHaveCount(0);
        await api(reviewer.ctx).post(`${started.casePath}/decide`, {
          requirement_id: "legal",
          outcome: "Approve",
        });
        const now = await api(reviewer.ctx).get<CaseRead>(started.casePath);
        const approval = now.evaluation.requirements.find((r) => r.id === "approval");
        expect(approval?.status, "Approval is open after both reviews").toBe("open");
        return { reviewerId: reviewer.actorId, approverId: approver.actorId };
      });

    await test.step("the approver approves from the emailed link on a phone with no JavaScript", async () => {
      let found: Awaited<ReturnType<typeof search>> = [];
      await expect
        .poll(async () => {
          found = await search(inbox, `to:approver@example.com ${runMarker} Case`);
          return found.filter((m) => m.Subject.includes(`Case ${started.caseNumber}`)).length;
        }, pollOptions)
        .toBe(1);
      const sent = found.find((m) => m.Subject.includes(`Case ${started.caseNumber}`));
      const mail = await message(inbox, (sent as { ID: string }).ID);
      const link = /(https?:\/\/[^\s<>"]+?\/email\/[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(
        mail.Text,
      )?.[1];
      expect(link, "the email carries the link").toBeTruthy();

      const phone = await browser.newContext({
        ...devices["Pixel 7"],
        viewport: { width: 390, height: 844 },
        javaScriptEnabled: false,
      });
      try {
        const approverPage: Page = await phone.newPage();
        expect((await approverPage.goto(link as string))?.status()).toBe(200);
        await expect(approverPage.getByText(vendor).first()).toBeVisible();
        await expect(approverPage.getByText(`Quote ${runMarker}`).first()).toBeVisible();
        await approverPage.getByLabel("Reason").fill(`Approved from phone ${runMarker}`);
        await approverPage.getByRole("button", { name: "Approve", exact: true }).click();
        await expect(approverPage.getByRole("status")).toContainText("Decision recorded");
      } finally {
        await phone.close();
      }
      const now = await api(started.requester.ctx).get<CaseRead>(started.casePath);
      expect(now.case.final_state).toBe("approved");
    });

    await test.step("the administrator generates and downloads the audit package", async () => {
      await as("admin");
      await page.goto(`/projects/purchasing/cases/${started.caseId}?tab=history`);
      const section = page.getByRole("region", { name: "Audit package" });
      await section.getByRole("button", { name: "Generate audit package" }).click();
      const download = section
        .getByRole("listitem")
        .getByRole("button", { name: /^Download the package as of .* UTC$/ });
      await expect(download).toBeVisible({ timeout: 120_000 });
      const saved = page.waitForEvent("download");
      await download.click();
      const file = await saved;
      expect(file.suggestedFilename()).toMatch(
        new RegExp(`^case-${started.caseNumber}-audit-\\d{4}-\\d{2}-\\d{2}-\\d{6}\\.zip$`),
      );

      const zip = await readFile(await file.path());
      expect(zipEntry(zip, "package.pdf").byteLength).toBeGreaterThan(0);
      const bundle = JSON.parse(zipEntry(zip, "package.json").toString("utf8")) as AuditBundle;
      expect(bundle.organization.name).toBe(name);
      const audited = bundle.cases[0];
      expect(audited?.id).toBe(started.caseId);
      expect(audited?.final_state).toBe("approved");
      const decisions = (audited?.decisions ?? [])
        .filter((d) => d.superseded_by_history_id === null)
        .map((d) => [d.requirement_id, d.outcome, d.channel, d.actor_id]);
      expect(decisions).toEqual([
        ["documents", "Submit", "web", started.requester.actorId],
        ["budget", "Approve", "web", people.reviewerId],
        ["legal", "Approve", "web", people.reviewerId],
        ["approval", "Approve", "email", people.approverId],
      ]);
      const documents = (audited?.evidence ?? []).flatMap((e) => e.document?.name ?? []).sort();
      expect(documents).toEqual([`Justification ${runMarker}`, `Quote ${runMarker}`]);
    });
  } finally {
    for (const ctx of opened) await ctx.dispose();
  }
});
