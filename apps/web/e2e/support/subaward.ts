import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import type { Page as ListPage } from "../../src/lib/collections.ts";
import { api } from "./api.ts";
import { requireService } from "./env.ts";
import { type MailpitMessage, message, search } from "./mailpit.ts";
import { pollOptions } from "./poll.ts";
import { grantRole } from "./projects.ts";
import { addFile } from "./purchase.ts";
import type { SignedIn } from "./session.ts";

/**
 * The Subaward monitoring template's cases against the running app (docs/subrecipient-monitoring-
 * plan.md): a subaward awarded through the API, so its reports ask the subrecipient's people, and
 * what a participant does on the page their email opens.
 */

const usd = (amount: string) => ({ amount, currency: "USD" });
const choice = (option_id: string) => ({ option_id });

/** The day `months` calendar months and then `days` days from today, as a date fact holds it. */
const fromToday = (months: number, days = 0) => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(new Date().getUTCDate(), last) + days);
  return d.toISOString().slice(0, 10);
};

/**
 * The subaward's intake for the Party at low risk, its budget period from 3 months and a day back,
 * so whatever day the run falls on Quarter 1 has just ended and is asked: it opened 1 to 4 days back,
 * as a month's end clamps the day, so it is due in 25 to 28 days; and Quarter 2 is not yet asked.
 */
export const subawardIntake = (partyId: string) => ({
  party: { record_id: partyId },
  federal_award_date: fromToday(-4),
  period_of_performance_start: fromToday(-3, -1),
  period_of_performance_end: fromToday(9, -2),
  budget_period_start: fromToday(-3, -1),
  budget_period_end: fromToday(9, -2),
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

/**
 * A subaward of the Party started by `starter` and awarded: the determination, the
 * exclusion check with its SAM.gov record, the risk assessment with its memo, and the agreement
 * submitted by them and approved by the finance director. Its quarterly reports then ask the
 * Party's people. Answers the case with its path.
 */
export async function awardedSubaward(o: {
  /** Who starts it: not the grants manager, whom separation from the submitter keeps from its reviews. */
  starter: APIRequestContext;
  reviewer: APIRequestContext;
  approver: APIRequestContext;
  baseURL: string;
  projectId: string;
  partyId: string;
  marker: string;
}) {
  const processes = await api(o.reviewer).get<ListPage<{ id: string; slug: string }>>(
    `/api/v1/projects/${o.projectId}/processes?limit=200`,
  );
  const started = await api(o.starter).post<{ case: { id: string; number: number } }>(
    `/api/v1/projects/${o.projectId}/cases`,
    {
      process_id: processes.items.find((p) => p.slug === "subaward-monitoring")?.id,
      intake_values: subawardIntake(o.partyId),
    },
  );
  const path = `/api/v1/projects/${o.projectId}/cases/${started.case.id}`;
  const decide = (by: APIRequestContext, requirement_id: string, outcome: string) =>
    api(by).post(`${path}/decide`, { requirement_id, outcome });
  const file = (requirementId: string, type: string) =>
    addFile({
      requester: o.reviewer,
      baseURL: o.baseURL,
      projectId: o.projectId,
      casePath: path,
      type,
      name: `${type} ${o.marker}`,
      fileName: `${type}-${o.marker}.txt`,
      contentType: "text/plain",
      bytes: Buffer.from(`The ${type} for the end-to-end run ${o.marker}.\n`),
      requirementId,
    });
  await decide(o.reviewer, "determination", "Subaward");
  await file("exclusion", "sam-exclusion-record");
  await decide(o.reviewer, "exclusion", "Not excluded");
  await file("risk", "risk-assessment-memo");
  await decide(o.reviewer, "risk", "Accept");
  await file("agreement", "subaward-agreement");
  await decide(o.reviewer, "agreement", "Submit");
  await decide(o.approver, "agreement-approval", "Approve");
  return { ...started.case, path };
}

/** The newest email to `address` with `subject`, once Mailpit holds `count` of them. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An outside participant's subject (wave 7, outside O1): the act, the ask, their Party, and the day
 * it is due, "Submit: Quarter 1 reports for Ferncliff Housing Alliance, due 10 Nov", or a later
 * email of the same ask, which replies to it.
 */
export const participantSubject = (
  ask: { act: "Submit"; requirement: string } | { act: "Meet a condition" },
  party: string,
  reply: "first" | "any" = "first",
) =>
  new RegExp(
    `^${reply === "any" ? "(Re: )?" : ""}${
      ask.act === "Submit" ? `Submit: ${escaped(ask.requirement)}` : "Meet a condition"
    } for ${escaped(party)}(, due \\d+ \\w{3})?$`,
  );

export async function emailTo(
  inbox: string,
  address: string,
  subject: string | RegExp,
  count = 1,
): Promise<MailpitMessage> {
  let found: { ID: string }[] = [];
  const matches = (m: { Subject: string }) =>
    typeof subject === "string" ? m.Subject === subject : subject.test(m.Subject);
  await expect
    .poll(
      async () => {
        found = (await search(inbox, `to:${address}`)).filter(matches);
        return found.length;
      },
      { message: `${count} emails to ${address}: ${subject}`, ...pollOptions },
    )
    .toBe(count);
  // Mailpit lists the newest first.
  return message(inbox, (found[0] as { ID: string }).ID);
}

/**
 * Chooses a file on the participant's page, which its Submit sends (wave 7, outside slice B): into
 * the row of the document `type` names, or, with no type, the first row still missing; on a page
 * with no rows, as a condition's, by "What is it?".
 */
export async function addOnPage(page: Page, file: string, marker: string, type?: string) {
  const bytes = {
    name: file,
    mimeType: "application/pdf",
    buffer: Buffer.from(`%PDF-1.4 ${file} ${marker}`),
  };
  const asks = page.getByLabel("What is it?");
  if (await asks.count()) {
    // One type alone is said, not offered (ET-10), so only a list is chosen from.
    const offered = await asks.evaluate((e) => e.tagName === "SELECT");
    if (type && offered) await asks.selectOption({ label: type });
    await page.locator('input[type="file"][name="file"]').setInputFiles(bytes);
    return;
  }
  const row = type
    ? page.getByLabel(type, { exact: false })
    : page
        .locator("li")
        .filter({ hasText: ", still needed" })
        .locator('input[type="file"]')
        .first();
  await row.setInputFiles(bytes);
}

/** The grants manager returns Quarter 1 reports: the performance report again, and the whole quarter. */
export const returnQuarter1 = (reviewer: APIRequestContext, casePath: string) =>
  api(reviewer).post(`${casePath}/decide`, {
    requirement_id: "q1-review",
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

/**
 * A project for one run of a participant's flow: who acts in it, the Organization's name, and the
 * project made with the Subaward monitoring template on, Rowan Reviewer its grants manager and Ada
 * Approver its finance director.
 */
export async function subawardProject(
  person: (username: string) => Promise<SignedIn>,
  name: string,
) {
  const [admin, reviewer, approver] = [
    await person("admin"),
    await person("reviewer"),
    await person("approver"),
  ];
  const calls = api(admin.ctx);
  const org = (await calls.get<{ organization: { name: string } }>("/api/v1/whoami")).organization
    .name;
  const project = await calls.post<{ id: string; slug: string }>("/api/v1/projects", { name });
  const enable = async () => {
    await calls.post(`/api/v1/projects/${project.id}/enable-template`, {
      template: "subaward-monitoring",
    });
    await grantRole(admin.ctx, "reviewer@example.com", "Grants manager", project.id);
    await grantRole(admin.ctx, "approver@example.com", "Finance director", project.id);
  };
  /** A party's record, by name, of kind organization. */
  const partyNamed = async (party: string) =>
    calls.post<{ id: string }>("/api/v1/records", {
      object_id: (
        await calls.get<ListPage<{ id: string; slug: string }>>("/api/v1/objects?limit=200")
      ).items.find((o) => o.slug === "party")?.id,
      values: { name: party, kind: choice("organization") },
    });
  /** The project's Subaward monitoring process. */
  const processId = async () =>
    (
      await calls.get<ListPage<{ id: string; slug: string }>>(
        `/api/v1/projects/${project.id}/processes?limit=200`,
      )
    ).items.find((p) => p.slug === "subaward-monitoring")?.id as string;
  /** A subaward about `partyId`, started by Avery and awarded, so its Quarter 1 reports ask the party's people. */
  const award = (partyId: string, marker: string, baseURL: string) =>
    awardedSubaward({
      starter: admin.ctx,
      reviewer: reviewer.ctx,
      approver: approver.ctx,
      baseURL,
      projectId: project.id,
      partyId,
      marker,
    });
  return { admin, reviewer, approver, calls, org, project, enable, partyNamed, processId, award };
}

/** Mailpit's address, or the test skipped where there is no inbox to read the email from. */
export function inboxOrSkip(): string {
  const url = requireService("MAILPIT_URL");
  test.skip(!url, "MAILPIT_URL is not set, so there is no inbox to read the email from.");
  return url as string;
}

/** Runs `act` on a desktop page with JavaScript, signed in as `as`, beside the phone the test drives. */
export async function onDesktop(
  browser: Browser,
  as: SignedIn,
  act: (page: Page) => Promise<void>,
): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    javaScriptEnabled: true,
    isMobile: false,
    hasTouch: false,
  });
  try {
    await context.addCookies((await as.ctx.storageState()).cookies);
    await act(await context.newPage());
  } finally {
    await context.close();
  }
}
