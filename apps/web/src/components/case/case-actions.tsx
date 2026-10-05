import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { MoreHorizontalIcon } from "lucide-react";
import { Fragment, useMemo, useRef } from "react";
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
  ];
}

/** The case's commands behind one control in the page's header. */
export function CaseActions({ detail }: { detail: CaseDetail }) {
  const offered = offeredCaseActs(detail, useNewerVersion(detail));
  return offered.length ? <ActMenu id={CASE_ACTIONS} label="Case actions" items={offered} /> : null;
}

/** Acts that end or take away, last in their menu below a separator, in the destructive colour. */
const destructive: Act[] = ["remove", "close"];

/**
 * Route commands behind one "..." control, each item opening its form in place, on the
 * requirement `requirementId` when it is a requirement's.
 */
export function ActMenu({
  id,
  label,
  items,
  requirementId,
}: {
  id: string;
  label: string;
  items: { act: Act; label: string }[];
  requirementId?: string;
}) {
  const navigate = useNavigate();
  // An item opens a form that takes focus (openAct), so the menu must not return focus to its
  // control then; Escape still does.
  const opening = useRef(false);
  return (
    <DropdownMenu
      onOpenChange={(open: boolean) => {
        if (open) opening.current = false;
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            id={id}
            variant="ghost"
            size="icon-sm"
            touch
            aria-label={label}
            className="max-md:-my-2"
          />
        }
      >
        <MoreHorizontalIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44" finalFocus={() => !opening.current}>
        {items.map((item, index) => (
          <Fragment key={item.act}>
            {destructive.includes(item.act) && index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem
              variant={destructive.includes(item.act) ? "destructive" : "default"}
              className="max-md:min-h-11"
              onClick={() => {
                opening.current = true;
                void openAct(navigate, item.act, requirementId);
              }}
            >
              {item.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
