import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { CaretPopover } from "@/components/layers";

/** Where a suggestion menu is open: what follows its trigger, and where the caret is. */
export interface Suggesting {
  query: string;
  rect: () => DOMRect | null;
}

/** Options under a name, as the cite menu groups them by kind; the mention menu has one, unnamed. */
export interface SuggestionGroup<T> {
  label?: string;
  items: readonly T[];
}

/**
 * A menu of suggestions at an editor's caret (docs/client/case-page.md, Mentions; docs/client/
 * pages.md, Pages and references): focus stays in the editor, which names the menu's listbox and
 * its active option; Up and Down move, Enter or Tab chooses, and Escape closes, the suggestion's
 * own key. `onChoose` must read only refs and state setters, since an editor keeps the first
 * renderer it is given.
 */
export function useSuggestionMenu<Q extends Suggesting, T>(
  listId: string,
  onChoose: (item: T, at: Q) => void,
) {
  const [at, setAt] = useState<Q | null>(null);
  // Where it last stood and what it asked, kept while it closes.
  const [last, setLast] = useState<Q | null>(null);
  const [active, setActive] = useState(0);
  // What the menu shows, in order, which the list gives once it has drawn; the keys read it.
  const shown = useRef<readonly T[]>([]);
  const [count, setCount] = useState(0);
  // Whether the list is drawn, so the editor names it only while it is in the page.
  const [drawn, setDrawn] = useState(false);
  const offer = (items: readonly T[], showing: boolean) => {
    shown.current = items;
    setCount(items.length);
    setDrawn(showing);
  };
  const latest = useRef({ at, active });
  useLayoutEffect(() => {
    latest.current = { at, active };
  });
  const choose = (item: T, where: Q) => {
    setAt(null);
    onChoose(item, where);
  };
  const key = (event: KeyboardEvent): boolean => {
    const now = latest.current;
    const items = shown.current;
    if (!now.at) return false;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      if (items.length) setActive((now.active + step + items.length) % items.length);
      return true;
    }
    const chosen = items[now.active];
    if ((event.key === "Enter" || event.key === "Tab") && chosen !== undefined) {
      choose(chosen, now.at);
      return true;
    }
    return false;
  };
  const open = (next: Q | null) => {
    if (next && next.query !== latest.current.at?.query) setActive(0);
    setAt(next);
    if (next) setLast(next);
  };
  /** The suggestion's renderer, given where each of its updates leaves the menu. */
  const render = (where: (props: SuggestionProps) => Q) => () => {
    const show = (props: SuggestionProps) => open(where(props));
    return {
      onStart: show,
      onUpdate: show,
      onExit: () => open(null),
      onKeyDown: ({ event }: SuggestionKeyDownProps) => key(event),
    };
  };
  /** The editor's attributes while the menu is drawn: its listbox, and its active option. */
  const attributes: Record<string, string> =
    at === null || !drawn
      ? {}
      : {
          "aria-controls": listId,
          ...(active < count && { "aria-activedescendant": `${listId}-${active}` }),
        };
  return { listId, at, last, active, offer, choose, render, attributes };
}

export type SuggestionMenu<Q extends Suggesting, T> = ReturnType<typeof useSuggestionMenu<Q, T>>;

/**
 * The menu itself, beside the caret, above it on a phone so the keyboard leaves it in view, as
 * Slack's sits: a listbox whose options the editor names as active, and a polite status of how
 * many match. While `groups` is read it says `reading`, or stays closed when there is none.
 */
export function SuggestionList<Q extends Suggesting, T>({
  menu,
  groups,
  label,
  listLabel,
  reading,
  empty,
  count,
  itemKey,
  className,
  optionClassName,
  children,
}: {
  menu: SuggestionMenu<Q, T>;
  groups: readonly SuggestionGroup<T>[] | undefined;
  label: string;
  listLabel: string;
  reading?: string;
  empty: string;
  count: (n: number) => string;
  itemKey: (item: T) => string;
  className?: string;
  optionClassName?: string;
  children: (item: T) => ReactNode;
}) {
  const phone = useIsMobile();
  const items = groups?.flatMap((g) => g.items);
  const open = menu.at !== null && (items !== undefined || reading !== undefined);
  useLayoutEffect(() => {
    menu.offer(items ?? [], open);
  });
  const { at, active, listId } = menu;
  const option = (item: T, i: number) => (
    <div
      key={itemKey(item)}
      id={`${listId}-${i}`}
      role="option"
      tabIndex={-1}
      aria-selected={i === active}
      // Chosen on press, so the editor keeps focus.
      onPointerDown={(event) => {
        event.preventDefault();
        if (at) menu.choose(item, at);
      }}
      className={cn(
        "relative flex min-h-8 cursor-default flex-col justify-center rounded-md px-2 py-1 text-sm pointer-coarse:min-h-11",
        "aria-selected:bg-accent aria-selected:text-accent-foreground",
        optionClassName,
      )}
    >
      {children(item)}
    </div>
  );
  let next = 0;
  const list = (groups ?? []).map((group) => {
    const options = group.items.map((item) => option(item, next++));
    return group.label === undefined ? (
      options
    ) : (
      // biome-ignore lint/a11y/useSemanticElements: a listbox's options are grouped by role, as the ARIA listbox pattern groups them; a fieldset groups form controls.
      <div key={group.label} role="group" aria-label={group.label}>
        <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">{group.label}</p>
        {options}
      </div>
    );
  });
  return (
    <>
      <CaretPopover
        open={open}
        anchor={{ getBoundingClientRect: () => menu.last?.rect() ?? new DOMRect() }}
        side={phone ? "top" : "bottom"}
        align="start"
        aria-label={label}
        className={cn("gap-0 p-1", className)}
      >
        {items === undefined ? (
          <p id={listId} className="px-2 py-1.5 text-sm text-muted-foreground">
            {reading}
          </p>
        ) : items.length > 0 ? (
          <div id={listId} role="listbox" aria-label={listLabel}>
            {list}
          </div>
        ) : (
          <p id={listId} className="px-2 py-1.5 text-sm text-muted-foreground">
            {empty}
          </p>
        )}
      </CaretPopover>
      <div role="status" className="sr-only">
        {at !== null && items !== undefined && count(items.length)}
      </div>
    </>
  );
}
