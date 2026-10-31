import { uninstalledRepair } from "../../apps/uninstall.ts";
import { caseBriefAfterTranscript } from "../../assistant/brief-job.ts";
import { generateAuditPackage } from "../../audit-package/job.ts";
import { renewAuditPackage } from "../../audit-package/renewal.ts";
import { chatJobKinds } from "../../chat/jobs.ts";
import { chatWorkspaceJobKinds } from "../../chat/workspaces.ts";
import { decideChecks } from "../../checks/decide.ts";
import { versionChecks } from "../../checks/upload-job.ts";
import { readCaseMailbox } from "../../context/mailbox.ts";
import { documentProcessing } from "../../documents/processing.ts";
import { checkSourceVersions } from "../../documents/source-check.ts";
import { countDiscard } from "../../drafts/operations.ts";
import { askForCodeJob } from "../../email/access-codes.ts";
import { exportJobKinds } from "../../exports/assemble.ts";
import { applyInBackground, undoInBackground } from "../../imports/apply.ts";
import { resurfaceInbox } from "../../inbox/index.ts";
import { selfReminder } from "../../inbox/remind-me.ts";
import { teamsJobKinds } from "../../meetings/teams.ts";
import { checkNoticeOpened, recordDeliveryFailure } from "../../notifications/delivery.ts";
import { sendDigest, sendDigests } from "../../notifications/digest.ts";
import { sendNotification } from "../../notifications/index.ts";
import { renewExpiringLink } from "../../notifications/renew.ts";
import { auditWatchParty, auditWatchSweep } from "../../records/audit-watch.ts";
import { disposeMaterial } from "../../retention/disposal.ts";
import { judgeSubscriptions } from "../../views/judge.ts";
import { deliver } from "../../webhooks/deliveries.ts";
import { dispatch } from "../../webhooks/dispatch.ts";
import type { DefinedJobKind } from "../define.ts";
import type { JobKind } from "../kind.ts";
import { deadline } from "./deadline.ts";
import { rebuildProjections, reevaluateCase, reprojectOpenCases } from "./rebuild-projections.ts";
import { reminder } from "./reminder.ts";

/**
 * Every job kind the service runs, each declared beside the work it does. A kind that runs out of
 * attempts is raised to a person, except those whose own failure would only make more mail or
 * whose card says it (the notice, the snooze, the summary, and the approval card's jobs). Recording
 * a failure is built into every worker (jobs/worker.ts), so it is not listed here.
 */
export const jobKinds: Record<string, JobKind> = kindsByName([
  deadline,
  reminder,
  rebuildProjections,
  reprojectOpenCases,
  reevaluateCase,
  documentProcessing,
  renewAuditPackage,
  checkSourceVersions,
  readCaseMailbox,
  generateAuditPackage,
  versionChecks,
  decideChecks,
  sendNotification,
  recordDeliveryFailure,
  checkNoticeOpened,
  renewExpiringLink,
  resurfaceInbox,
  selfReminder,
  sendDigests,
  sendDigest,
  auditWatchSweep,
  auditWatchParty,
  disposeMaterial,
  ...chatJobKinds,
  dispatch,
  judgeSubscriptions,
  deliver,
  uninstalledRepair,
  caseBriefAfterTranscript,
  ...chatWorkspaceJobKinds,
  ...teamsJobKinds,
  ...exportJobKinds,
  applyInBackground,
  undoInBackground,
  countDiscard,
  askForCodeJob,
]);

/** The kinds by name, refusing a name given twice, as the Registry refuses an operation's (G-23). */
export function kindsByName(
  // Declared through `defineJobKind` alone, which makes a kind say what its failure raises.
  kinds: readonly DefinedJobKind<never>[],
): Record<string, JobKind> {
  const out: Record<string, JobKind> = {};
  for (const kind of kinds) {
    if (kind.name in out) throw new Error(`Job kind ${kind.name} is registered twice.`);
    out[kind.name] = kind;
  }
  return out;
}
