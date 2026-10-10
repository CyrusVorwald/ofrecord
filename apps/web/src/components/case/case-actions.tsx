import type { CaseDetail } from "@ofrecord/schemas";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { ActionsMenu, type MenuAction } from "@/components/actions-menu";
import { type Act, openAct } from "@/lib/case";
import { processList } from "@/lib/tables";

export const CASE_ACTIONS = "case-actions";

/** A version of a process, by its id and number. */
export interface VersionRef {
  id: string;
  number: number;
}

/** The current version of the case's process, once the Project's processes are read, when it is newer than the case's. */
export function useNewerVersion(detail: CaseDetail): VersionRef | undefined {
  const { data } = useQuery(processList(detail.case.project_id));
  const process = data?.items.find((p) => p.id === detail.case.process_id);
  const id = process?.current_version_id;
  const number = process?.current_version_number ?? 0;
  const at = detail.process_version_number;
  return useMemo(() => (id && number > at ? { id, number } : undefined), [id, number, at]);
}

/** The case's own forms the engine offers the reader, migrating only to a newer version. */
export function offeredCaseActs(
  detail: CaseDetail,
  newer?: VersionRef,
): { act: Act; label: string }[] {
  const offers = (command: string) => detail.evaluation.actions.some((a) => a.command === command);
  return [
    ...(offers("add-requirement") ? [{ act: "add", label: "Add requirement" } as const] : []),
    ...(newer && offers("migrate-case")
      ? [{ act: "migrate", label: `Migrate to version ${newer.number}` } as const]
      : []),
    ...(offers("close-case") ? [{ act: "close", label: "Close case" } as const] : []),
    ...(offers("reopen-case") ? [{ act: "reopen-case", label: "Reopen case" } as const] : []),
  ];
}

/** The case's commands behind one control in the page's header. */
export function CaseActions({ detail }: { detail: CaseDetail }) {
  const actions = useActActions(offeredCaseActs(detail, useNewerVersion(detail)));
  return actions.length ? (
    <ActionsMenu id={CASE_ACTIONS} label="Case actions" actions={actions} />
  ) : null;
}

/** Acts that end or take away, last in their menu below a separator, in the destructive colour. */
const destructive: Act[] = ["remove", "close"];

/**
 * Route commands as a menu's actions, each opening its form in place, which takes focus, on the
 * requirement `requirementId` when it is a requirement's.
 */
export function useActActions(
  items: readonly { act: Act; label: string }[],
  requirementId?: string,
): MenuAction[] {
  const navigate = useNavigate();
  return items.map(({ act, label }) => ({
    label,
    opens: true,
    destructive: destructive.includes(act),
    run: () => void openAct(navigate, act, requirementId),
  }));
}
