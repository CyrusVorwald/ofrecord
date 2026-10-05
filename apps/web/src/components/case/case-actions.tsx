import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { useNavigate } from "@tanstack/react-router";
import { MoreHorizontalIcon } from "lucide-react";
import { Fragment, useRef } from "react";
import { type Act, openAct } from "@/lib/case";

export const CASE_ACTIONS = "case-actions";

/** The case's own forms the engine offers the reader. */
export function offeredCaseActs(detail: CaseDetail): { act: Act; label: string }[] {
  return detail.evaluation.actions.some((a) => a.command === "add-requirement")
    ? [{ act: "add", label: "Add requirement" }]
    : [];
}

/** The case's commands behind one control in the page's header. */
export function CaseActions({ detail }: { detail: CaseDetail }) {
  const offered = offeredCaseActs(detail);
  return offered.length ? <ActMenu id={CASE_ACTIONS} label="Case actions" items={offered} /> : null;
}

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
            {item.act === "remove" && index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem
              variant={item.act === "remove" ? "destructive" : "default"}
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
