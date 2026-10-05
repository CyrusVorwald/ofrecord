import { cn } from "@ofrecord/ui/lib/utils";
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useState,
} from "react";
import { TextField } from "@/components/settings/fields";
import { useListNavigation } from "@/hooks/use-list-navigation";

/**
 * A stack of cards that open in place, as the process editor's parts and an object's attributes
 * are (docs/client-architecture.md, The process editor): one stop of a roving focus, Enter or a
 * press opening a card into its fields with focus on its name, and Escape closing it with focus
 * back on the card.
 */
export interface CardStack {
  openId: string | null;
  open: (id: string) => void;
  close: (id: string) => void;
  /** Focuses the element with this id once the page shows it. */
  focusOn: (id: string) => void;
  itemProps: ReturnType<typeof useListNavigation>["itemProps"];
}

/** A card of a stack: side by side from `md` with the rest of its row, as a definition's tier is. */
export const cardClass =
  "min-w-0 rounded-lg border bg-card text-sm text-pretty md:min-w-64 md:flex-1";

/** A card's ids: the card, and its fields by name, unique across the page's stacks. */
export const cardId = (id: string) => `card-${id}`;
export const fieldId = (id: string, field: string) => `part-${id}-${field}`;
export const nameFieldId = (id: string) => fieldId(id, "name");

/** The stack over `order`, its cards by id, focus moved through `focusOn`. */
export function useCardStack(order: string[], focusOn: (id: string) => void): CardStack {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = useCallback(
    (id: string) => {
      setOpenId(id);
      focusOn(nameFieldId(id));
    },
    [focusOn],
  );
  const { itemProps } = useListNavigation(order, open);
  const close = (id: string) => {
    setOpenId(null);
    focusOn(cardId(id));
  };
  return { openId, open, close, focusOn, itemProps };
}

export function ClosedCard({
  id,
  stack,
  move,
  bare,
  className,
  ...props
}: {
  id: string;
  stack: CardStack;
  move?: (delta: -1 | 1) => void;
  bare?: boolean;
} & ComponentProps<"button">) {
  const { onKeyDown, ...roving } = stack.itemProps(id);
  return (
    <button
      type="button"
      id={cardId(id)}
      {...props}
      {...roving}
      onKeyDown={(event) => {
        if (move && event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault();
          move(event.key === "ArrowUp" ? -1 : 1);
        } else onKeyDown(event);
      }}
      onClick={() => stack.open(id)}
      className={cn(
        "text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        !bare && cn(cardClass, "px-3 py-2.5 hover:bg-muted max-md:min-h-11"),
        className,
      )}
    />
  );
}

export function OpenCard({
  id,
  stack,
  label,
  name,
  onName,
  nameProblem,
  nameDescription,
  sentence,
  notes,
  actions,
  bare,
  className,
  children,
}: {
  id: string;
  stack: CardStack;
  label: string;
  name: string;
  onName?: ((name: string) => void) | undefined;
  nameProblem?: string | undefined;
  nameDescription?: ReactNode;
  sentence?: string | undefined;
  notes?: ReactNode;
  actions?: ReactNode;
  bare?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if ((event.target as HTMLElement).closest('[aria-expanded="true"]')) return;
    event.preventDefault();
    stack.close(id);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in the card closes it.
    <div
      onKeyDown={onKeyDown}
      className={cn("flex flex-col gap-4", !bare && cn(cardClass, "p-3"), className)}
    >
      {sentence && <p className="font-medium">{sentence}</p>}
      <fieldset
        aria-label={label}
        className={cn("grid gap-4", bare ? "md:grid-cols-3" : "md:grid-cols-2")}
      >
        {onName ? (
          <TextField
            id={nameFieldId(id)}
            label="Name"
            value={name}
            onChange={(event) => onName(event.target.value)}
            problem={nameProblem}
            description={nameDescription}
          />
        ) : (
          <p id={nameFieldId(id)} tabIndex={-1} className="font-medium outline-none md:col-span-2">
            {name}
          </p>
        )}
        {children}
      </fieldset>
      {notes && <div className="flex flex-col gap-2 text-muted-foreground">{notes}</div>}
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
