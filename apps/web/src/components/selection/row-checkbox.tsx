import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { cn } from "@ofrecord/ui/lib/utils";
import type { RowSelection } from "@/hooks/use-list-navigation";
import type { Action } from "@/lib/actions";
import { SELECT_KEYS } from "@/lib/list-cursor";

/**
 * A row's checkbox, as Linear's and Gmail's rows have: from 768 px seen on the row the keys are on,
 * the row under the pointer, or the row holding focus, and on every row once any is selected; on a
 * phone, a 44 px target seen once any is selected, the first chosen from the row's menu by a long
 * press. Shift with a press extends the selection to it. `className` places it in its row.
 */
export function RowCheckbox({
  label,
  checked,
  selecting,
  tabIndex,
  onToggle,
  className,
}: {
  label: string;
  checked: boolean;
  /** Whether any row is selected, so every row shows its checkbox. */
  selecting: boolean;
  tabIndex?: number | undefined;
  onToggle: (range: boolean) => void;
  className?: string;
}) {
  return (
    <span
      data-slot="row-checkbox"
      data-selecting={selecting ? "" : undefined}
      className={cn(
        "flex shrink-0 items-center justify-center pointer-coarse:size-11 max-md:not-data-selecting:hidden md:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100 md:group-data-active/row:opacity-100 md:data-selecting:opacity-100",
        className,
      )}
    >
      <Checkbox
        aria-label={label}
        checked={checked}
        className="pointer-coarse:after:-inset-3.5"
        tabIndex={tabIndex}
        onCheckedChange={(_, details) => {
          const { event } = details as { event: Event };
          onToggle(event instanceof MouseEvent && event.shiftKey);
        }}
      />
    </span>
  );
}

/**
 * Selecting a row, or letting it go, from its menu: X does the same on the current row, and on a
 * phone a long press opens the menu, so it starts a selection there.
 */
export const selectAction = (id: string, picked: RowSelection): Action => ({
  id: "select",
  label: picked.ids.has(id) ? "Deselect" : "Select",
  key: { ...SELECT_KEYS.toggle, local: true },
  scope: "row",
  kind: "focus",
  run: () => picked.toggle(id),
});
