import { useEffect, useEffectEvent, useRef } from "react";
import { useWrite } from "./writes";

/**
 * Records the reader's first open of the case's Assignments that wait on them, and of the
 * Evidence item whose document is open, for the Audit package's certificate (docs/audit-package.md,
 * Certificate). The server keeps the first of each and ignores the rest, so the page sends each once
 * per visit and shows nothing, whatever the answer. `from` is the Teams or Slack card, or Teams tab,
 * whose link opened it.
 */
export function useRecordOpen(
  projectId: string,
  caseId: string,
  evidenceId: string | undefined,
  from: "teams" | "slack" | undefined,
  /** False while the case is not yet shown, as My work's pane before it settles on a row. */
  shown = true,
) {
  const record = useWrite("record-case-open", { invalidates: [] });
  const sent = useRef(new Set<string>());
  const send = useEffectEvent((key: string, evidence: string | undefined) => {
    if (sent.current.has(key)) return;
    sent.current.add(key);
    record.mutate({
      project_id: projectId,
      case_id: caseId,
      ...(evidence ? { evidence_id: evidence } : {}),
      ...(from ? { from } : {}),
    });
  });
  useEffect(() => {
    if (shown) send(`case:${caseId}`, undefined);
  }, [caseId, shown]);
  useEffect(() => {
    if (shown && evidenceId) send(`evidence:${caseId}:${evidenceId}`, evidenceId);
  }, [caseId, evidenceId, shown]);
}
