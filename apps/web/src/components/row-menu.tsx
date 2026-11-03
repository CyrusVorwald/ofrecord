import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@ofrecord/ui/components/context-menu";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ReactElement, type ReactNode, useRef } from "react";
import { KeyHint } from "@/components/key-hint";
import { type Action, bind, useActions } from "@/lib/actions";
import { copyLink } from "@/lib/copy-link";

/** The key that opens the current row's menu; the menu key does too. */
const MENU_KEY = bind("F10", { shift: true });

/** Opens the menu of `row` as a right press at its start would; Enter on a settings row does too. */
export function openMenu(row: HTMLElement | null) {
  if (!row) return;
  const box = row.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: box.left + 24,
      clientY: box.top + box.height / 2,
    }),
  );
}

/**
 * "Open", which goes to the row's address through the router, so it never depends on which of
 * the page's links with that address a lookup finds (a case shows in each of its groups).
 */
export const openLinkAction = (
  href: string,
  navigate: (options: { href: string }) => Promise<unknown>,
): Action => ({
  id: "open",
  label: "Open",
  scope: "row",
  kind: "navigate",
  run: () => navigate({ href }),
});

/** Copy link's id: an item that acts inside the tap on a phone's sheet. */
const COPY_LINK = "copy-link";

/** "Copy link", which takes no width in the row; its toast names `what` it links to. */
export const copyLinkAction = (href: string, what?: string): Action => ({
  id: COPY_LINK,
  label: "Copy link",
  scope: "row",
  kind: "soft",
  run: () => copyLink(href, what),
});

/**
 * A list's row, `render`, with its `actions` in a menu a right press opens, as Linear's rows have:
 * each with its key, a disabled one with its reason, and a destructive one last. While the row is
 * the list's current row, the palette lists them first, under `label`. Shift with F10 or
 * the menu key opens it on the list's current row, and the row's keyed actions act while it is
 * current. An item that goes somewhere or puts focus on a control keeps the focus it sets; any
 * other returns focus to the row's link. On a phone a long press opens it as a bottom sheet with
 * its own history entry, as a menu's is (CT-7): an item acts once the entry is popped, but Copy
 * link, which iOS lets write the clipboard only inside the tap.
 */
export function RowMenu({
  label,
  actions,
  render,
  children,
}: {
  label: string;
  actions: Action[];
  render: ReactElement;
  children: ReactNode;
}) {
  const row = useRef<HTMLDivElement | null>(null);
  const chosen = useRef<Action | null>(null);
  // Every item, under the row's name, so the palette leads with the current row's (Linear's Cmd-K).
  useActions([
    ...actions.map((action) => ({
      ...action,
      group: action.group ?? label,
      element: action.element ?? (() => row.current),
    })),
    {
      id: "row-menu",
      label: "Open the row's menu",
      key: MENU_KEY,
      scope: "row",
      kind: "focus",
      element: () => row.current,
      run: () => openMenu(row.current),
    },
  ]);
  const ordered = [
    ...actions.filter((action) => !action.destructive),
    ...actions.filter((action) => action.destructive),
  ];
  return (
    <ContextMenu
      onOpenChange={(open: boolean) => {
        if (open) chosen.current = null;
      }}
    >
      <ContextMenuTrigger ref={row} render={render} className="select-auto">
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="min-w-56"
        finalFocus={() => {
          const kind = chosen.current?.kind;
          if (kind === "navigate" || kind === "focus") return false;
          return row.current?.querySelector("a") ?? true;
        }}
      >
        <ContextMenuGroup>
          <ContextMenuLabel>{label}</ContextMenuLabel>
          {ordered.map((action, index) => (
            <MenuItem
              key={action.id}
              action={action}
              separated={!!action.destructive && index > 0}
              onChoose={() => {
                chosen.current = action;
                void action.run();
              }}
            />
          ))}
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function MenuItem({
  action,
  separated,
  onChoose,
}: {
  action: Action;
  separated: boolean;
  onChoose: () => void;
}) {
  const disabled = action.enabled === false;
  return (
    <>
      {separated && <ContextMenuSeparator />}
      <ContextMenuItem
        disabled={disabled}
        variant={action.destructive ? "destructive" : "default"}
        onClick={onChoose}
        {...(action.id === COPY_LINK ? { "data-in-gesture": "" } : {})}
        className={cn(disabled && "data-disabled:opacity-100")}
      >
        <span className={cn("flex min-w-0 flex-col", disabled && "text-muted-foreground")}>
          {action.label}
          {disabled && action.disabledReason && (
            <span className="text-xs text-pretty">{action.disabledReason}</span>
          )}
        </span>
        {action.key && (
          <ContextMenuShortcut className="pl-4 tracking-normal max-md:hidden">
            <KeyHint bound={action.key} />
          </ContextMenuShortcut>
        )}
      </ContextMenuItem>
    </>
  );
}
