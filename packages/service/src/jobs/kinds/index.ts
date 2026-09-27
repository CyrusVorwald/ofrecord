import { sql } from "drizzle-orm";
import { z } from "zod";
import { generateAuditPackage } from "../../audit-package/job.ts";
import { repairProjections } from "../../cases/projections.ts";
import { processVersion } from "../../documents/processing.ts";
import { checkSourceVersions } from "../../documents/source-check.ts";
import { sendNotification } from "../../notifications/index.ts";
import { scopeOf } from "../../scope.ts";
import { one } from "../../session/index.ts";
import { defineJobKind } from "../define.ts";
import type { JobKind } from "../worker.ts";
import { deadline } from "./deadline.ts";

/** Projections rebuild on request, under the Case lock (cases/projections.ts). */
export const rebuildProjections = defineJobKind({
  name: "rebuild-projections",
  payload: z.object({ case_id: z.string() }),
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    await (await repairProjections(ctx.tx, scopeOf(ctx), job.payload.case_id)).emit();
  },
  async failure(ctx, job) {
    const caseId = job.payload.case_id;
    const found = await one<{ number: number }>(
      ctx.tx,
      sql`SELECT number FROM cases WHERE id = ${caseId}`,
    );
    const n = found ? `Case ${found.number}` : "a case";
    return { title: `Status refresh failed: ${n}`, what: `refresh the status of ${n}`, caseId };
  },
});

export { deadline, processVersion };

/**
 * The Phase 1 job kinds, each declared beside the work it does: a deadline re-checks at fire time,
 * projections rebuild on request, a document version is processed after its bytes are confirmed,
 * sources are polled for changes, an Audit package is generated, and a notice is sent. Each but the
 * notice says what it was for, so a job that runs out of attempts is raised to a person; a failing
 * mailer is only audited, never raised, so it cannot cause more mail. Recording a failure is built
 * into every worker (jobs/worker.ts), so it is not listed here.
 */
export const jobKinds: Record<string, JobKind> = Object.fromEntries(
  [
    deadline,
    rebuildProjections,
    processVersion,
    checkSourceVersions,
    generateAuditPackage,
    sendNotification,
  ].map((kind) => [kind.name, kind]),
);
