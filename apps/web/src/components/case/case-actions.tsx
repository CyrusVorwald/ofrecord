import type { CaseDetail } from "@ofrecord/schemas";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ActionsMenu, type MenuAction } from "@/components/actions-menu";
import { type Act, type CaseAct, type CaseSearch, openAct } from "@/lib/case";
import { mayRun, useSession } from "@/lib/session";
import { processList } from "@/lib/tables";
import { focusAuditPackage } from "./audit-packages";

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
): { act: CaseAct; label: string }[] {
  const offers = (command: string) => detail.evaluation.actions.some((a) => a.command === command);
  return [
    ...(offers("add-requirement") ? [{ act: "add", label: "Add step" } as const] : []),
    ...(newer && offers("migrate-case")
      ? [{ act: "migrate", label: `Migrate to version ${newer.number}` } as const]
      : []),
    ...(offers("close-case") ? [{ act: "close", label: "Close case" } as const] : []),
    ...(offers("reopen-case") ? [{ act: "reopen-case", label: "Reopen case" } as const] : []),
  ];
}

/**
 * The case's commands behind one control in the page's header, then Remind me, and the audit package,
 * which opens History at its section with focus on Generate (product principle 9: one press away
 * from every case, and never in the way).
 */
export function CaseActions({
  detail,
  onRemind,
  follow,
}: {
  detail: CaseDetail;
  /** Opens "Remind me at" (wave 7, IW-7), the reader's own, offered on every case they read. */
  onRemind?: () => void;
  /** Follow or Unfollow the case, the reader's own (wave 7, daily walkthrough D-7). */
  follow?: { label: string; toggle: (say: boolean) => void } | undefined;
}) {
  const navigate = useNavigate();
  const audit = mayRun(useSession(), "generate-audit-package", detail.case.project_id);
  const acts = useActActions(offeredCaseActs(detail, useNewerVersion(detail)));
  const actions = [
    ...acts.filter((a) => !a.destructive),
    ...(follow ? [{ label: follow.label, run: () => follow.toggle(true) }] : []),
    ...(onRemind ? [{ label: "Remind me…", opens: true, run: onRemind }] : []),
    ...(audit
      ? [
          {
            label: "Audit package",
            opens: true,
            run: () =>
              void navigate({
                to: ".",
                search: ({ act: _act, requirement: _r, file: _f, ...prev }: CaseSearch) => ({
                  ...prev,
                  tab: "history" as const,
                }),
              }).then(focusAuditPackage),
          },
        ]
      : []),
    // What ends the case stays last, after its separator.
    ...acts.filter((a) => a.destructive),
  ];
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

/**
 * The act a route command's layer holds: the address's while it names one of `acts`, else the one
 * it last named, so its form stays mounted, closed, and Escape or Back keep what was typed, as a
 * `FormDialog` keeps it (docs/client-architecture.md, Layers, not reveals). Another act starts a
 * new form, as does another case; `next`, after Cancel or an applied command, starts the next one
 * empty. `key` names the form's round and its case, so no form typed on one case opens on another.
 */
export function useHeldAct<A extends Act>(
  act: Act | undefined,
  acts: readonly A[],
  /** The case the form is about: another case (j, the palette) starts a new form (review M1). */
  subject: string,
) {
  const [held, setHeld] = useState<{ act: A; round: number; subject: string } | null>(null);
  const asked = acts.includes(act as A) ? (act as A) : undefined;
  if (held && held.subject !== subject)
    setHeld(asked ? { act: asked, round: held.round + 1, subject } : null);
  else if (asked && held?.act !== asked)
    setHeld({ act: asked, round: (held?.round ?? 0) + 1, subject });
  return {
    held: held?.act,
    key: held ? `${held.subject}-${held.act}-${held.round}` : "",
    open: asked !== undefined && asked === held?.act,
    next: () => setHeld((was) => was && { ...was, round: was.round + 1 }),
  };
}
