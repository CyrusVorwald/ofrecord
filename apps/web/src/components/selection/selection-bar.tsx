import { Button } from "@ofrecord/ui/components/button";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { Separator } from "@ofrecord/ui/components/separator";
import { Tip } from "@ofrecord/ui/components/tip";
import { XIcon } from "lucide-react";
import { useEffect, useId } from "react";
import { KeyTip } from "@/components/key-tip";
import { type Action, bind, isSingleKey, useSingleKeys } from "@/lib/actions";

/** Escape clears the selection, as the bar's X does. */
const CLEAR_KEY = bind("Escape");

/** An action on the rows selected, as the registry holds it. */
export type BarAction = Action;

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
const barControlId = (id: string) => `selection-${id}`;

/**
 * The rows selected and what may be done to all of them, held at the bottom centre of the screen
 * while any is selected, as Linear's and Gmail's bars are: how many, each action, and Clear. An
 * action some rows refuse says how many it applies to and why the others are left; one none take
 * is disabled with why, both in its tip and to a screen reader. Its keys are shown from 768 px; a
 * phone presses.
 */
export function SelectionBar({
  count,
  actions,
  onClear,
}: {
  count: number;
  actions: BarAction[];
  onClear: () => void;
}) {
  const id = useId();
  // While the bar is held, the toasts sit above it, so neither covers the other (`AppToaster`).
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
          className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-xl border bg-popover p-1.5 text-sm text-popover-foreground shadow-lg max-md:w-full max-md:gap-0"
        >
          <p
            className="shrink-0 px-2 font-medium whitespace-nowrap tabular-nums max-md:px-1"
            aria-live="polite"
          >
            {count} selected
          </p>
          <Separator
            orientation="vertical"
            className="mx-1 data-vertical:h-5 data-vertical:self-center max-md:hidden"
          />
          {actions.map((action) => (
            <BarButton key={action.id} action={action} describedBy={`${id}-${action.id}`} />
          ))}
          <Separator
            orientation="vertical"
            className="mx-1 data-vertical:h-5 data-vertical:self-center max-md:hidden"
          />
          <KeyTip label="Clear the selection" bound={CLEAR_KEY}>
            <Button
              variant="ghost"
              size="icon-sm"
              touch
              aria-label="Clear the selection"
              className="shrink-0"
              onClick={onClear}
            >
              <XIcon aria-hidden />
            </Button>
          </KeyTip>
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
  // Its key, shown and named on the control, but a single key while single keys are off (KB-7).
  const singleKeys = useSingleKeys();
  const key = action.key && (singleKeys || !isSingleKey(action.key)) ? action.key : undefined;
  return (
    <>
      <Tip label={note ?? action.label} shortcut={key}>
        <Button
          id={barControlId(action.id)}
          variant="ghost"
          size="sm"
          // Under a coarse pointer the count, Decide on N, Actions, and Clear keep to one line.
          className="shrink-0 pointer-coarse:px-2"
          touch
          disabled={disabled}
          focusableWhenDisabled
          aria-describedby={note ? describedBy : undefined}
          onClick={() => void action.run()}
        >
          {action.label}
          {key && (
            <Kbd aria-hidden className="max-md:hidden">
              {key.display}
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
