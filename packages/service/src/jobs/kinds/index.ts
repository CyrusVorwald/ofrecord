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
import { askForCodeJob } from "../../email/access-codes.ts";
import { exportJobKinds } from "../../exports/assemble.ts";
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
import type { JobKind } from "../kind.ts";
import { deadline } from "./deadline.ts";
import { rebuildProjections, reevaluateCase, reprojectOpenCases } from "./rebuild-projections.ts";
import { reminder } from "./reminder.ts";

/**
 * The Phase 1 job kinds, each declared beside the work it does: a deadline re-checks at fire time,
 * as an Assignment's reminder does (wave 4),
 * projections rebuild on request and after a role change, a Record's change re-evaluates its open
 * cases, a document version is processed after
 * its bytes are confirmed, sources are polled for changes, an Audit package is generated, a file added
 * to a case is checked, a requirement a check may decide is checked and decided, a notice is sent, a snoozed inbox group comes back, each hour the daily summaries due are sent, and each day a Project that watches single audits reads the FAC, and an export is assembled once its packages are ready and expires after 7 days. Each but the
 * notice, the snooze, the summary, and the approval card's jobs (ADR 0014), whose card says it, says what it was for, so a job that runs out of attempts is raised to a person; a notice
 * that did not reach its person is recorded and raised (delivery.ts), and a link sent is checked for opening when it expires; a failing
 * mailer is only audited, never raised, so it cannot cause more mail. Recording a failure is built
 * into every worker (jobs/worker.ts), so it is not listed here.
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
  askForCodeJob,
]);

/** The kinds by name, refusing a name given twice, as the Registry refuses an operation's (G-23). */
export function kindsByName(
  kinds: readonly (JobKind & { name: string })[],
): Record<string, JobKind> {
  const out: Record<string, JobKind> = {};
  for (const kind of kinds) {
    if (kind.name in out) throw new Error(`Job kind ${kind.name} is registered twice.`);
    out[kind.name] = kind;
  }
  return out;
}
