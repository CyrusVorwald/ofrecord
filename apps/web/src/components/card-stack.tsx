import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { CatchBoundary } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import {
  type ComponentProps,
  createContext,
  type KeyboardEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ErrorMessage } from "@/components/error-message";
import { TextField } from "@/components/fields";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { type Action, bind, useActions } from "@/lib/actions";
import type { Act } from "@/lib/draft-history";

/**
 * A stack of cards that open in place, as the process editor's parts and an object's attributes
 * are (docs/client/process-editor.md, The process editor): one stop of a roving focus, Enter or a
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

/**
 * Where a stack's open card shows when the page has a side panel for it (docs/client-architecture.md,
 * The process editor; Layers, not reveals): the panel's element, null until it is drawn. Absent, a
 * card opens in place of its row, as an object's attributes and a form's fields do.
 */
export const CardPanelSlot = createContext<{
  slot: HTMLElement | null;
  /** The panel's top, above the card, where the open card's findings show (`CardFindings`). */
  top: HTMLElement | null;
} | null>(null);
/**
 * Where the open card's own findings show: the panel's top for the card the panel holds, none
 * (in place, under its fields) for any other card, a step's check in it included.
 */
export const FindingsSlot = createContext<HTMLElement | null>(null);
/** Inside the panel: a card nested in the open one, a step's checks, opens in place there. */
const InPanel = createContext(false);

/**
 * A card of a stack, `closed` or `open`. With a side panel, the closed row stays where it is while
 * its card is open, marked as the one open, and the open card shows in the panel, so nothing in
 * the stack moves (ST-1); without one, or nested in the open card, it opens in place.
 */
export function StackedCard({
  isOpen,
  closed,
  inPlace,
  children,
}: {
  isOpen: boolean;
  closed: ReactNode;
  /** The open card where it opens in place, when it is laid out apart from the panel's. */
  inPlace?: ReactNode;
  children: ReactNode;
}) {
  const panelled = usePanelled();
  if (!isOpen) return closed;
  if (!panelled) return <CardBoundary>{inPlace ?? children}</CardBoundary>;
  return (
    <>
      {closed}
      <CardBoundary>{children}</CardBoundary>
    </>
  );
}

/**
 * An open card's own boundary: a read under it waits or fails inside the card, never at the
 * route's, which would hide the editor and with it the side panel the card is drawn in, so the
 * card would stop reading, the editor show again, and the read start over until React gave up
 * (quality web-14 review, M1). A failure says so in the card, with Try again.
 */
function CardBoundary({ children }: { children: ReactNode }) {
  const { reset: readAgain } = useQueryErrorResetBoundary();
  return (
    <CatchBoundary
      getResetKey={() => "card"}
      errorComponent={({ error, reset }) => (
        <ErrorMessage error={error}>
          <Button
            variant="link"
            className="h-auto p-0"
            onClick={() => {
              readAgain();
              reset();
            }}
          >
            Try again
          </Button>
        </ErrorMessage>
      )}
    >
      <Suspense fallback={null}>{children}</Suspense>
    </CatchBoundary>
  );
}

/** Whether a card opened here shows in the side panel, not in place. */
function usePanelled() {
  const panel = useContext(CardPanelSlot);
  const nested = useContext(InPanel);
  return !!panel && !nested;
}

/** A card of a stack: side by side from `md` with the rest of its row, as a definition's tier is. */
export const cardClass =
  "min-w-0 rounded-lg border bg-card text-sm text-pretty md:min-w-64 md:flex-1";

/** A card's ids: the card, and its fields by name, unique across the page's stacks. */
export const cardId = (id: string) => `card-${id}`;
export const fieldId = (id: string, field: string) => `part-${id}-${field}`;
export const nameFieldId = (id: string) => fieldId(id, "name");

/** Which card is open, where several stacks share it so another part of the page can open one. */
export type OpenState = [string | null, (id: string | null) => void];

/**
 * The keys a stack hears on its own cards, listed by the shortcut help as the page's (AUT-X1),
 * never pressed by the page: Enter opens a card, Escape closes it, and Alt with an arrow moves one.
 */
const opening: Action[] = [
  {
    id: "card-open",
    label: "Open card",
    key: bind("Enter", { local: true }),
    scope: "page",
    kind: "focus",
    run: () => {},
  },
  {
    id: "card-close",
    label: "Close card",
    key: bind("Escape", { local: true }),
    scope: "page",
    kind: "focus",
    run: () => {},
  },
];
const movingOnly: Action[] = [
  {
    id: "card-remove",
    label: "Remove",
    key: bind("Delete", { local: true }),
    scope: "page",
    kind: "focus",
    run: () => {},
  },
  {
    id: "card-up",
    label: "Move up",
    key: bind("ArrowUp", { alt: true, local: true }),
    scope: "page",
    kind: "focus",
    run: () => {},
  },
  {
    id: "card-down",
    label: "Move down",
    key: bind("ArrowDown", { alt: true, local: true }),
    scope: "page",
    kind: "focus",
    run: () => {},
  },
];

const keysOfMoving = [...opening, ...movingOnly];

/**
 * The stack over `order`, its cards by id, focus moved through `focusOn`; its own open card unless
 * `shared`; its keys listed by the help, Move up and Move down where its cards `move`.
 */
export function useCardStack(
  order: string[],
  focusOn: (id: string) => void,
  shared?: OpenState,
  move = true,
): CardStack {
  useActions(move ? keysOfMoving : opening);
  const own = useState<string | null>(null);
  const [openId, setOpenId] = shared ?? own;
  const open = useCallback(
    (id: string) => {
      setOpenId(id);
      focusOn(nameFieldId(id));
    },
    [focusOn, setOpenId],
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
  remove,
  bare,
  className,
  ...props
}: {
  id: string;
  stack: CardStack;
  move?: (delta: -1 | 1) => void;
  /** Delete or Backspace on the closed card removes it, said with Undo, as Linear deletes by key (A14). */
  remove?: () => void;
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
        } else if (remove && (event.key === "Delete" || event.key === "Backspace")) {
          event.preventDefault();
          remove();
        } else onKeyDown(event);
      }}
      onClick={() => stack.open(id)}
      // Its card open in the side panel, the row stays and says it is the one open.
      aria-current={stack.openId === id || undefined}
      className={cn(
        "text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
        !bare &&
          cn(
            cardClass,
            "px-3 py-2.5 hover:bg-muted pointer-coarse:min-h-11 aria-[current=true]:border-primary aria-[current=true]:bg-muted",
          ),
        bare && "aria-[current=true]:underline",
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
  nameLabel = "Name",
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
  nameLabel?: string;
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
    // An open list inside takes Escape first; a folded row's open trigger does not (A15).
    if (
      event.target instanceof Element &&
      event.target.closest('[aria-expanded="true"]:not([data-panel-open])')
    )
      return;
    event.preventDefault();
    stack.close(id);
  };
  const panel = useContext(CardPanelSlot);
  const nested = useContext(InPanel);
  // In the side panel, the panel is its frame.
  const card = (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in the card closes it, unless an open list inside takes it first.
    <div
      onKeyDown={onKeyDown}
      className={cn(
        "flex flex-col gap-4",
        !bare && cn(cardClass, "p-3", panel && !nested && "border-0 bg-transparent p-0"),
        className,
      )}
    >
      <fieldset
        aria-label={label}
        className={cn("grid gap-4", bare && !panel ? "md:grid-cols-3" : "md:grid-cols-2")}
      >
        {onName ? (
          <TextField
            id={nameFieldId(id)}
            label={nameLabel}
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
        {/* Its fields' reads wait or fail here, in the card where it is drawn (M1). */}
        <CardBoundary>{children}</CardBoundary>
      </fieldset>
      {/* Under the fields, so the sentence growing as they change moves none of them (ST-1). */}
      {sentence && <p className="font-medium">{sentence}</p>}
      {notes && (
        <div className="flex flex-col gap-2 text-muted-foreground empty:hidden">{notes}</div>
      )}
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
  if (!panel || nested) return <FindingsSlot.Provider value={null}>{card}</FindingsSlot.Provider>;
  return (
    panel.slot &&
    createPortal(
      <InPanel.Provider value>
        <FindingsSlot.Provider value={panel.top}>{card}</FindingsSlot.Provider>
      </InPanel.Provider>,
      panel.slot,
    )
  );
}

/** A change to a draft: its edit, and for Remove, Move, and Add, its act, said with Undo (AU-2). */
export type Change<D> = (edit: (draft: D) => D, act?: Act) => void;

/** Where focus may land on a card that came back: open on its name, else on its row. */
export const cardFocus = (id: string) => [nameFieldId(id), cardId(id)];

/**
 * The moves `mover` allows a card of the draft, and the move, which keeps focus on what moved: on
 * its card, or on the same button while it can move further, else on the other. Each is said with
 * Undo, by the card's `name`.
 */
export function movesOf<D>(
  editing: Pick<CardStack, "openId" | "focusOn"> & {
    definition: D;
    change: Change<D>;
  },
  id: string,
  mover: (draft: D, id: string, delta: -1 | 1) => D,
  name: string,
) {
  const { definition, change, focusOn } = editing;
  const moves = ([-1, 1] as const).filter((delta) => mover(definition, id, delta) !== definition);
  const move = (delta: -1 | 1) => {
    if (!moves.includes(delta)) return;
    const moved = mover(definition, id, delta);
    const back = [...cardFocus(id), fieldId(id, delta < 0 ? "down" : "up")];
    change(() => moved, {
      said: `Moved ${name} ${delta < 0 ? "up" : "down"}`,
      undoFocus: back,
      redoFocus: back,
    });
    const again = mover(moved, id, delta) !== moved;
    focusOn(editing.openId === id ? fieldId(id, delta < 0 === again ? "up" : "down") : cardId(id));
  };
  return { moves, move };
}

/** Move up and Move down, shown only where there is one, then Remove when `remove` is given. */
export const partActions = (
  id: string,
  moves: (-1 | 1)[],
  move: (delta: -1 | 1) => void,
  remove: (() => void) | undefined,
) =>
  (moves.length > 0 || remove) && (
    <>
      {moves.map((delta) => (
        <Button
          key={delta}
          id={fieldId(id, delta < 0 ? "up" : "down")}
          variant="outline"
          size="sm"
          touch
          onClick={() => move(delta)}
        >
          {delta < 0 ? "Move up" : "Move down"}
        </Button>
      ))}
      {remove && (
        <Button variant="ghost" size="sm" touch onClick={remove} className="text-destructive">
          Remove
        </Button>
      )}
    </>
  );

/**
 * Removes the card `id`, named `name`, from the draft with `edit`, focus moving as
 * `focusAfterRemoving` moves it, said with Undo, which brings the card back with focus on it.
 * `also` names what else the removal changed, in the same past-tense clause, so the sentence
 * reads true after "Undone:" and "Redone:" too.
 */
export function removeCard<D>(
  editing: Pick<CardStack, "focusOn"> & { change: Change<D> },
  card: { id: string; name: string; order: string[]; fallback: string; also?: string | undefined },
  edit: (draft: D) => D,
) {
  const at = card.order.indexOf(card.id);
  const next = card.order[at + 1] ?? card.order[at - 1];
  const to = next ? cardId(next) : card.fallback;
  editing.change(edit, {
    said: `Removed ${card.name}${card.also ? ` and ${card.also}` : ""}`,
    undoFocus: cardFocus(card.id),
    redoFocus: to,
  });
  editing.focusOn(to);
}

/** An outline button that adds a card to the draft. */
export const AddButton = ({
  children,
  ...props
}: { children: ReactNode } & ComponentProps<typeof Button>) => (
  <Button variant="outline" size="sm" touch className="self-start" {...props}>
    <PlusIcon aria-hidden />
    {children}
  </Button>
);
