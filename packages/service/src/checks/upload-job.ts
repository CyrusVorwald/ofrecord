import type { Refusal } from "@ofrecord/schemas";
import { z } from "zod";
import { isServiceError } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { planRuns } from "./inputs.ts";
import { runPlannedIn } from "./operations.ts";

/** One try and three retries (docs/assisted-submission.md, Failure and latency). */
const ATTEMPTS = 4;

/**
 * The Checks on a file's type once its Version is added to a Case (docs/assisted-submission.md,
 * Where Checks run): planned in one transaction, asked outside any, and written in another, whose
 * `check_run.completed` the reviewer's page hears. A model that did not answer is asked again by
 * the next attempt, the answered runs kept, and the last stores what it got. A failure is only
 * audited, since the people the Requirement waits on are already asked. A file removed since, or
 * Checks off, leave no run.
 */
export const versionChecks = defineJobKind({
  name: "run-version-checks",
  payload: z.object({
    project_id: z.string(),
    case_id: z.string(),
    document_version_id: z.string(),
  }),
  key: (p) => `run-version-checks:${p.case_id}:${p.document_version_id}`,
  maxAttempts: ATTEMPTS,
  leaseSeconds: 120,
  async perform(job, worker) {
    try {
      const planned = await worker.transaction((ctx) => planRuns(ctx.tx, job.payload));
      await runPlannedIn(worker.transaction, planned, { retry: job.attempts < ATTEMPTS });
    } catch (error) {
      const code = isServiceError(error) && (error.details.refusal as Refusal | undefined)?.code;
      if (code !== "evidence-unknown" && code !== "checks-unavailable") throw error;
    }
  },
});
