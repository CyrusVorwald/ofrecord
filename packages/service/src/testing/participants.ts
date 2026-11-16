import type { OutboundEmail } from "@ofrecord/ports";
import type { ParticipantRow, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import type { ResolvedLink } from "../auth/magic-links.ts";
import type { EmailEvidenceInput } from "../email/add-evidence.ts";
import { rows } from "../session/index.ts";
import { decideByLink, type Harness } from "./harness.ts";

/**
 * A Project that asks a Party's External Participants (2; docs/external-participants-plan.md): the
 * Subaward monitoring template with its first Requirement made Quarter 2 reports, a submission by the
 * people invited for Subrecipient, and its Exclusion check, the Grants manager's, able to return it
 * with asks. Ferncliff Housing Alliance and Marrow Hill Senior Services are its Parties; the reviewer
 * is the Grants manager and the approver the Finance director.
 */
export interface PartyFixture {
  projectId: string;
  processId: string;
  ferncliff: string;
  marrow: string;
  invite(
    recordId: string,
    email: string,
    displayName: string,
  ): Promise<z.output<typeof ParticipantRow>>;
  /**
   * Starts a subaward of the Party as the Admin, so the grants manager who reviews it did not
   * submit it (docs/process-definition.md, Separation of duties).
   */
  start(party: string): Promise<{ id: string; number: number; record_id: string }>;
  /** The messages sent to an address, oldest first. */
  mailTo(address: string): OutboundEmail[];
  /** The newest emailed link to an address, opened. */
  linkTo(address: string): Promise<{ message: OutboundEmail; secret: string; link: ResolvedLink }>;
}

export const REPORTS = "determination";
export const REVIEW = "exclusion";

const usd = (amount: string) => ({ amount, currency: "USD" });
const choice = (option_id: string) => ({ option_id });

/**
 * The day `months` calendar months and then `days` days from `now`, as a date fact holds it: the
 * day of the month is kept, clamped to the target month's last, as the e2e suite's subaward does
 * (apps/web/e2e/support/subaward.ts).
 */
const dayFrom = (now: Date, months: number, days = 0) => {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(now.getUTCDate(), last) + days))
    .toISOString()
    .slice(0, 10);
};

/**
 * A Subaward monitoring intake for the Party at low risk, its budget period from 3 months and a day
 * before `now`, so whatever day the test runs Quarter 1 has just ended and is asked: it opened 1 to
 * 4 days back, as a month's end clamps the day, so it is due in 25 to 28 days; and Quarter 2 is not
 * yet asked. A test reads the harness clock's day, never a fixed one, so its periods do not drift.
 */
export const subawardIntake = (partyId: string, now: Date) => ({
  party: { record_id: partyId },
  federal_award_date: dayFrom(now, -4),
  period_of_performance_start: dayFrom(now, -3, -1),
  period_of_performance_end: dayFrom(now, 9, -2),
  budget_period_start: dayFrom(now, -3, -1),
  budget_period_end: dayFrom(now, 9, -2),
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

/** A file as the emailed page sends one. */
export const emailFile = (text: string, contentType = "text/plain", originalName = "quote.txt") => {
  const bytes = new TextEncoder().encode(text);
  return {
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    contentType,
    sizeBytes: bytes.byteLength,
    originalName,
  };
};

/** A file's body as a page posts it, before the API stages it. */
export interface PostedBody {
  body: ReadableStream<Uint8Array>;
  contentType: string;
  originalName: string;
  sizeBytes?: number;
}

/** Stages a posted file as the emailed page's parsing does (`emailStageFile`). */
export const stageByEmail = (
  h: Harness,
  link: ResolvedLink,
  file: PostedBody,
  as: { signedInAs?: string; accessCode?: string } = {},
) =>
  h.service.emailStageFile(
    link,
    { ...as, contentType: file.contentType, originalName: file.originalName },
    file.body,
  );

/** Adds a file through an emailed link as its page does: staged as it arrives, then added. */
export async function addByEmail(
  h: Harness,
  link: ResolvedLink,
  input: Omit<EmailEvidenceInput, "file"> & { file: PostedBody },
) {
  const { signedInAs, accessCode } = input;
  const file = await stageByEmail(h, link, input.file, {
    ...(signedInAs ? { signedInAs } : {}),
    ...(accessCode ? { accessCode } : {}),
  });
  return h.service.emailAddEvidence(link, { ...input, file });
}

/** `patches` changes Requirements by id, as Quarter 2 reports with a deadline and an escalation. */
export async function partyFixture(
  h: Harness,
  patches: Record<string, Partial<Requirement>> = {},
): Promise<PartyFixture> {
  const projectId = h.organization.projectId;
  const processId = (await h.enable("subaward-monitoring")).process.id;
  await h.grantRole("reviewer", "Grants manager");
  await h.grantRole("approver", "Finance director");
  const current = await h.run<{ current_version: { id: string; definition: ProcessDefinition } }>(
    "get-process",
    "admin",
    { project_id: projectId, process_id: processId },
  );
  const { definition } = current.current_version;
  await h.run("save-process-version", "admin", {
    project_id: projectId,
    process_id: processId,
    base_version_id: current.current_version.id,
    definition: {
      ...definition,
      requirements: definition.requirements.map((r) => ({
        ...r,
        ...(r.id === REPORTS
          ? {
              name: "Quarter 2 reports",
              kind: "submission",
              description:
                "Add the quarter's financial report and performance report, then submit.",
              assignment: { partyAttribute: "party" },
              requires: {
                documents: [{ type: "financial-report" }, { type: "performance-report" }],
              },
              outcomes: [{ name: "Submit", effect: "satisfies" }],
              // A submission by the Party: its own deadline, if any, comes from the patches.
              deadlineBusinessDays: undefined,
              distinctFromSubmitter: undefined,
            }
          : r.id === REVIEW
            ? {
                outcomes: [
                  ...(r.outcomes ?? []),
                  { name: "Return", effect: "returns", returns: [REPORTS] },
                ],
              }
            : {}),
        ...patches[r.id],
      })),
    },
  });
  const party = async (name: string, kind = "organization") =>
    (
      await h.run<{ id: string }>("create-record", "admin", {
        object_id: h.organization.partyObjectId,
        values: { name, kind: choice(kind) },
      })
    ).id;
  const ferncliff = await party("Ferncliff Housing Alliance");
  const marrow = await party("Marrow Hill Senior Services");
  const mailTo = (address: string) =>
    h.ports.email.sent.filter((m) => m.to.some((t) => t.address === address));
  return {
    projectId,
    processId,
    ferncliff,
    marrow,
    invite: (recordId, email, displayName) =>
      h.run("invite-external-participant", "admin", {
        record_id: recordId,
        email,
        display_name: displayName,
      }),
    start: async (partyId) =>
      (
        await h.run<{ case: { id: string; number: number; record_id: string } }>(
          "start-case",
          "admin",
          {
            project_id: projectId,
            process_id: processId,
            intake_values: subawardIntake(partyId, h.clock.now()),
          },
        )
      ).case,
    mailTo,
    async linkTo(address) {
      await h.drain();
      // The newest that carries a link: a receipt or a result carries none (wave 7, outside O21).
      const message = mailTo(address).findLast((m) => m.text.includes("/email/"));
      if (!message) throw new Error(`No message reached ${address}.`);
      const secret = h.linkIn(message);
      const resolved = await h.service.resolveMagicLink(secret);
      if (!resolved.ok)
        throw new Error(`The link to ${address} does not open: ${resolved.reason}.`);
      return { message, secret, link: resolved.link };
    },
  };
}

/** Emails a financial report and a performance report through the link, then submits. */
export async function submitReports(h: Harness, link: ResolvedLink) {
  for (const type of ["financial-report", "performance-report"])
    await addByEmail(h, link, { file: emailFile(`${type}.`), documentTypeSlug: type });
  return decideByLink(h, link, "Submit");
}

/** The notices recorded for an Actor, as the System reads them: kind, drop reason, sent. */
export const noticesOf = (h: Harness, actorId: string) =>
  h.sql("system", (tx) =>
    rows<{ id: string; kind: string; drop_reason: string | null; sent_at: Date | null }>(
      tx,
      sql`SELECT id, kind, drop_reason, sent_at FROM notifications WHERE actor_id = ${actorId} ORDER BY created_at, id`,
    ),
  );
