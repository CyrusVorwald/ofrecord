import { evaluate } from "@ofrecord/engine";
import type { TypeSource } from "@ofrecord/schemas";
import { typesForFiles } from "@ofrecord/schemas/file-type";
import { sql } from "drizzle-orm";
import { DOCUMENT_TYPE_CHECK, proposal } from "../checks/intake-answers.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one } from "../session/index.ts";
import type { LoadedCase } from "./load-state.ts";

/**
 * Where a file's document type came from, as the server finds it, never as a client says it (wave
 * 7, review S5): a rule or the file's name only when the requirement's own rule, read here under
 * the lock, gives that very type that way; a Check only when the run is the caller's own
 * document-type run over this upload that proposed that very type. Anything else is the person's
 * choice, which is what sending it asserts.
 */
export async function verifiedTypeSource(
  ctx: OperationContext,
  loaded: LoadedCase,
  file: {
    requirementId: string;
    fileId: string;
    originalName: string;
    slug: string;
    claimed: TypeSource | undefined;
    checkRunId: string | undefined;
  },
): Promise<{ source: TypeSource; checkRunId: string | null }> {
  const person = { source: "person" as const, checkRunId: null };
  if (file.claimed === "only_type" || file.claimed === "file_name") {
    const requirement = evaluate(loaded.state, ctx.now, undefined, ctx.actor.id).requirements.find(
      (r) => r.id === file.requirementId,
    );
    const [read] = typesForFiles(requirement?.evidence.accepts ?? [], [
      { name: file.originalName },
    ]);
    return read?.slug === file.slug && read.source === file.claimed
      ? { source: read.source, checkRunId: null }
      : person;
  }
  if (file.claimed === "check" && file.checkRunId) {
    const run = await one<Parameters<typeof proposal>[0] & { file_ids: string[] | null }>(
      ctx.tx,
      sql`SELECT answers, check_snapshot, result, steering_suspected,
                 (SELECT array_agg(f) FROM jsonb_array_elements(inputs) i, jsonb_array_elements_text(i->'ref'->'file_ids') f) AS file_ids
            FROM check_runs
           WHERE id = ${file.checkRunId} AND check_id = ${DOCUMENT_TYPE_CHECK}
             AND created_by_actor_id = ${ctx.actor.id}`,
    );
    const proposed = run && proposal(run);
    return proposed?.slug === file.slug && run?.file_ids?.includes(file.fileId)
      ? { source: "check", checkRunId: file.checkRunId }
      : person;
  }
  return person;
}
