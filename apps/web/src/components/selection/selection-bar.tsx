import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { Tip } from "@ofrecord/ui/components/tip";
import { XIcon } from "lucide-react";
import { useEffect, useId } from "react";
import type { Action } from "@/lib/actions";

/** A choice a bar action's menu offers, as Snooze offers its times; `separated` after a line. */
interface BarChoice {
  id: string;
  label: string;
  hint?: string;
  separated?: boolean;
  run: () => void;
}

/** An action on the rows selected, as the registry holds it, with the choices of its menu, if any. */
export type BarAction = Action & { choices?: { label: string; items: BarChoice[] } };

/** An action on the rows selected, as the registry holds it: the page's, over a single row's key. */
export const barAction = (
  action: Pick<BarAction, "id" | "label" | "run"> & Partial<BarAction>,
): BarAction => ({
  scope: "selection",
  kind: "soft",
  rank: 2,
  group: "Selected rows",
  ...action,
});

/** The id of an action's control in the bar, which its key puts focus on and a form opens beside. */
export const barControlId = (id: string) => `selection-${id}`;

/**
 * The rows selected and what may be done to all of them, held at the bottom centre of the screen
 * while any is selected, as Linear's and Gmail's bars are: how many, each action, and Clear. An
 * action some rows refuse says how many it applies to and why the others are left; one none take
 * is disabled with why, both in its tip and to a screen reader. An action with choices opens a
 * menu (`menu`, which its key opens too). Its keys are shown from 768 px; a phone presses.
 */
export function SelectionBar({
  count,
  actions,
  menu,
  onMenu,
  onClear,
}: {
  count: number;
  actions: BarAction[];
  /** The action whose menu is open. */
  menu?: string | undefined;
  onMenu?: (id: string | undefined) => void;
  onClear: () => void;
}) {
  const id = useId();
  // While the bar is held, the toasts sit above it, so neither covers the other (`Toaster`).
  const shown = count > 0;
  useEffect(() => {
    if (!shown) return;
    document.documentElement.dataset.rowsSelected = "";
    return () => {
      delete document.documentElement.dataset.rowsSelected;
    };
  }, [shown]);
  if (!shown) return null;
  return (
    <>
      {/* Room at the list's end, so the bar never covers its last rows. */}
      <div aria-hidden className="h-20 shrink-0" />
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
        <section
          aria-label="Selected rows"
          className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-xl border bg-popover p-1.5 text-sm text-popover-foreground shadow-lg max-md:w-full"
        >
          <p
            className="shrink-0 px-2 font-medium whitespace-nowrap tabular-nums"
            aria-live="polite"
          >
            {count} selected
          </p>
          <span aria-hidden className="mx-1 h-5 w-px bg-border max-md:hidden" />
          {actions.map((action) =>
            action.choices ? (
              <ChoiceAction
                key={action.id}
                action={action}
                open={menu === action.id}
                onOpenChange={(open) => onMenu?.(open ? action.id : undefined)}
                describedBy={`${id}-${action.id}`}
              />
            ) : (
              <BarButton key={action.id} action={action} describedBy={`${id}-${action.id}`} />
            ),
          )}
          <span aria-hidden className="mx-1 h-5 w-px bg-border max-md:hidden" />
          <Tip label="Clear the selection" shortcut="Esc">
            <Button
              variant="ghost"
              size="icon-sm"
              touch
              aria-label="Clear the selection"
              className="shrink-0"
              aria-keyshortcuts="Escape"
              onClick={onClear}
            >
              <XIcon aria-hidden />
            </Button>
          </Tip>
        </section>
      </div>
    </>
  );
}

/** What an action's tip and its screen reader text say beyond its label: why not, or for how many. */
const noteOf = (action: Action) =>
  action.enabled === false ? action.disabledReason : action.detail;

/** An action's control: its label and key, its note in its tip and to a screen reader. */
function BarButton({ action, describedBy }: { action: Action; describedBy: string }) {
  const note = noteOf(action);
  const disabled = action.enabled === false;
  return (
    <>
      <Tip label={note ?? action.label} {...(action.key ? { shortcut: action.key.display } : {})}>
        <Button
          id={barControlId(action.id)}
          variant="ghost"
          size="sm"
          className="shrink-0"
          touch
          disabled={disabled}
          focusableWhenDisabled
          aria-keyshortcuts={action.key?.aria}
          aria-describedby={note ? describedBy : undefined}
          onClick={() => void action.run()}
        >
          {action.label}
          {action.key && (
            <Kbd aria-hidden className="max-md:hidden">
              {action.key.display}
            </Kbd>
          )}
        </Button>
      </Tip>
      {note && (
        <span id={describedBy} className="sr-only">
          {note}
        </span>
      )}
    </>
  );
}

/** An action whose choices open in a menu over the bar, each sent on its choice. */
function ChoiceAction({
  action,
  open,
  onOpenChange,
  describedBy,
}: {
  action: BarAction;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  describedBy: string;
}) {
  const note = noteOf(action);
  const disabled = action.enabled === false;
  return (
    <DropdownMenu open={open && !disabled} onOpenChange={onOpenChange}>
      <Tip label={note ?? action.label} {...(action.key ? { shortcut: action.key.display } : {})}>
        <DropdownMenuTrigger
          render={
            <Button
              id={barControlId(action.id)}
              variant="ghost"
              size="sm"
              className="shrink-0"
              touch
              disabled={disabled}
              focusableWhenDisabled
              aria-keyshortcuts={action.key?.aria}
              aria-describedby={note ? describedBy : undefined}
            />
          }
        >
          {action.label}
          {action.key && (
            <Kbd aria-hidden className="max-md:hidden">
              {action.key.display}
            </Kbd>
          )}
        </DropdownMenuTrigger>
      </Tip>
      {note && (
        <span id={describedBy} className="sr-only">
          {note}
        </span>
      )}
      <DropdownMenuContent side="top" align="center" className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{action.choices?.label}</DropdownMenuLabel>
          {action.choices?.items.map((choice) => [
            choice.separated && <DropdownMenuSeparator key={`${choice.id}-line`} />,
            <DropdownMenuItem key={choice.id} onClick={choice.run} className="max-md:min-h-11">
              {choice.label}
              {choice.hint && (
                <span className="ml-auto pl-4 text-xs text-muted-foreground tabular-nums">
                  {choice.hint}
                </span>
              )}
            </DropdownMenuItem>,
          ])}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
