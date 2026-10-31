import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@ofrecord/ui/components/sheet";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { CheckIcon, MoreHorizontalIcon } from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from "react";
import { OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { afterLayerCloses, useBackCloses } from "@/components/form-dialog";
import { inGroup, useActions } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { useOnline } from "@/lib/online";
import { say } from "@/lib/toasts";

/**
 * One act of a list's menu, which the palette offers too. One whose `run` answers a promise sends
 * something to the server: the menu stays open on it, which reads `pending` until the answer, and a
 * refusal shows under it in the server's words (interaction standard FB-2, FB-3); the menu closes
 * once it is done. Escape closes it meanwhile; the answer then comes as a toast. One that `opens` a form leaves focus there.
 */
export interface ListMenuItem {
  id: string;
  /** Its words in the menu, "Export CSV". */
  label: string;
  /** Its words in the palette, which has no list around it: "Export cases as CSV". */
  paletteLabel: string;
  keywords?: string[];
  run: () => unknown;
  /** What it reads while its write is out: "Exporting…". */
  pending?: string;
  opens?: boolean;
  /** Whether it sends something, so it waits for a connection (OF-1). */
  sends?: boolean;
  /** Why it cannot be chosen now, under its label; absent, it can. */
  disabledReason?: string | undefined;
  /** What choosing it does beyond its label, under it: a selection built in the background. */
  detail?: string | undefined;
}

/**
 * A list's own acts behind one "…" at the end of its toolbar, beside Display (wave 7, RL-1 and
 * RL-12), as Attio's view menu holds "Export view as CSV" and Linear's holds its list's acts: Export
 * CSV, the audit package, the list as of a date. On a phone it is a sheet from the bottom (CT-7),
 * which leads with the current View's acts where the list passes them (review S9). Each item is
 * an action of the registry, so the palette and `?` list it; from the palette, the item is pressed
 * in the opened menu, so what it says shows in one place.
 */
export function ListMenu({
  label,
  group,
  items,
  triggerRef,
  lead,
}: {
  /** The control's name, "Case list actions". */
  label: string;
  /** The palette group its acts are listed under: the list's name. */
  group: string;
  items: ListMenuItem[];
  /** The "…" itself, which a form an item opens is anchored to. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
  /**
   * On a phone, a section before the list's own acts: the current View's (review S9), so the
   * toolbar has one "…". Its acts are the palette's already, so they are not listed again.
   */
  lead?: LeadSection | undefined;
}) {
  const online = useOnline();
  const phone = useIsMobile();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ id: string; error: unknown } | null>(null);
  const opening = useRef(false);
  /** Whether the menu is open now, read when a write's answer comes. */
  const shown = useRef(false);
  const own = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? own;
  // On a phone the sheet takes a history entry, so Back closes it (CT-7, re-check R2-N4).
  useBackCloses(phone && open, () => {
    shown.current = false;
    setOpen(false);
  });
  const reasonOf = (item: ListMenuItem) =>
    item.disabledReason ?? (item.sends && !online ? OFFLINE_REASON : undefined);
  const press = (item: ListMenuItem) => {
    if (pending || reasonOf(item)) return;
    setRefused(null);
    opening.current = item.opens === true;
    // On a phone a choice that writes nothing waits for the sheet's entry to go, so a form it
    // opens or a place it goes takes the page's history, never the sheet's (re-check R2-N4).
    if (phone && !item.pending && open) {
      setOpen(false);
      afterLayerCloses(() => void item.run());
      return;
    }
    const sent = item.run();
    if (!(sent instanceof Promise)) {
      setOpen(false);
      return;
    }
    setOpen(true);
    shown.current = true;
    setPending(item.id);
    sent.then(
      () => {
        setPending(null);
        setOpen(false);
      },
      (error: unknown) => {
        setPending(null);
        // Under the item while the menu is open; closed while it was out, said in a toast, the
        // one place left, with focus back on the "…" (review N2).
        if (shown.current) setRefused({ id: item.id, error });
        else {
          say(error instanceof ApiError ? error.message : "That could not be done. Try again.");
          trigger.current?.focus();
        }
      },
    );
  };
  useActions(
    inGroup(
      group,
      items.map((item) => ({
        id: item.id,
        label: item.paletteLabel,
        keywords: item.keywords,
        scope: "page" as const,
        // A write of the registry's, not an engine command, which only take and release are here:
        // server-confirmed, never undone, and drafted for an outside client (`sensitive: outside`).
        // A background export's email is the existing notice, no outside effect of its own (N10).
        kind: item.opens ? ("focus" as const) : ("soft" as const),
        opens: item.opens,
        detail: item.detail,
        disabledReason: reasonOf(item),
        run: () => press(item),
      })),
    ),
  );
  const entries = items.map((item) => (
    <MenuEntry
      key={item.id}
      item={item}
      reason={reasonOf(item)}
      out={pending === item.id}
      waiting={pending !== null && pending !== item.id}
      error={refused?.id === item.id ? refused.error : undefined}
      onPress={() => press(item)}
      sheet={phone}
    />
  ));
  if (phone)
    // On a phone a menu is a sheet from the bottom (CT-7), its lead section first.
    return (
      <Sheet
        open={open}
        onOpenChange={(next: boolean) => {
          shown.current = next;
          if (next) setRefused(null);
          setOpen(next);
        }}
      >
        <SheetTrigger
          render={
            <Button
              ref={trigger}
              variant="ghost"
              size="icon-sm"
              touch
              aria-label={label}
              className="text-muted-foreground"
            />
          }
        >
          <MoreHorizontalIcon aria-hidden />
        </SheetTrigger>
        <SheetContent side="bottom" className="max-h-svh overflow-y-auto pb-4">
          <SheetHeader>
            <SheetTitle>{label}</SheetTitle>
          </SheetHeader>
          {/* A menu in the sheet, its items one press each, the arrows moving between them. */}
          <div role="menu" aria-label={label} className="flex flex-col px-2" onKeyDown={moveInMenu}>
            {lead && (
              // The View's own acts, under its name, before the list's (review R2-N5).
              // biome-ignore lint/a11y/useSemanticElements: a group of a menu's items, which a fieldset (for form controls) is not
              <div role="group" aria-label={lead.title} className="flex flex-col">
                <p aria-hidden className="px-3 pt-1 text-sm font-medium">
                  {lead.title}
                </p>
                <LeadEntries
                  items={lead.items}
                  onChoose={(item) => {
                    opening.current = item.opens === true;
                    if (item.keepsOpen) return void item.run();
                    // Run once the sheet's entry is gone, as the list's own acts (R2-N4).
                    setOpen(false);
                    afterLayerCloses(() => void item.run());
                  }}
                />
              </div>
            )}
            {lead && <hr aria-hidden className="my-2" />}
            {entries}
          </div>
        </SheetContent>
      </Sheet>
    );
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next: boolean) => {
        // Escape or a press outside closes it while a write is out; its answer is then a toast.
        shown.current = next;
        if (next) {
          opening.current = false;
          setRefused(null);
        }
        setOpen(next);
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            ref={trigger}
            variant="ghost"
            size="icon-sm"
            touch
            aria-label={label}
            className="text-muted-foreground"
          />
        }
      >
        <MoreHorizontalIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label={label}
        className="w-64"
        finalFocus={() => !opening.current}
      >
        {entries}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One item of the menu: its label, "Exporting…" with a spinner while its write is out, why it
 * cannot be chosen or what it does under it, and its refusal in the server's words.
 */
function MenuEntry({
  item,
  reason,
  out,
  waiting,
  error,
  onPress,
  sheet,
}: {
  item: ListMenuItem;
  reason: string | undefined;
  out: boolean;
  waiting: boolean;
  error: unknown;
  onPress: () => void;
  /** In the phone's sheet, a row of its own rather than a menu's item. */
  sheet: boolean;
}) {
  const note = reason ?? item.detail;
  if (sheet)
    return (
      <SheetEntry
        item={item}
        disabled={reason !== undefined || waiting}
        out={out}
        note={note}
        error={error}
        onPress={onPress}
      />
    );
  return (
    <DropdownMenuItem
      disabled={reason !== undefined || waiting}
      aria-busy={out || undefined}
      closeOnClick={false}
      onClick={onPress}
      className={cn(
        (note !== undefined || error !== undefined) && "flex-col items-start",
        reason && "data-disabled:opacity-100",
      )}
    >
      <span className={cn("flex items-center gap-1.5", reason && "text-muted-foreground")}>
        {out && <Spinner aria-hidden />}
        {out ? (item.pending ?? item.label) : item.label}
      </span>
      {note && <span className="text-xs text-pretty text-muted-foreground">{note}</span>}
      {error !== undefined && <ErrorMessage error={error} />}
    </DropdownMenuItem>
  );
}

/** One of the list's acts as a row of the phone's sheet: as `MenuEntry`, without a menu. */
function SheetEntry({
  item,
  disabled,
  out,
  note,
  error,
  onPress,
}: {
  item: ListMenuItem;
  disabled: boolean;
  out: boolean;
  note: string | undefined;
  error: unknown;
  onPress: () => void;
}) {
  return (
    <div className="flex flex-col">
      <SheetRow
        role="menuitem"
        disabled={disabled}
        aria-busy={out || undefined}
        onClick={onPress}
        label={
          <span className="flex items-center gap-1.5">
            {out && <Spinner aria-hidden />}
            {out ? (item.pending ?? item.label) : item.label}
          </span>
        }
        note={note}
      />
      {error !== undefined && (
        <div className="px-3">
          <ErrorMessage error={error} />
        </div>
      )}
    </div>
  );
}

/** One act or choice of a phone sheet's lead section, as the current View's menu has (S9). */
export interface LeadItem {
  id: string;
  label: string;
  /** A choice of a group, shown under the group's label with whether it holds. */
  group?: string | undefined;
  checked?: boolean | undefined;
  radio?: boolean | undefined;
  detail?: string | undefined;
  disabledReason?: string | undefined;
  destructive?: boolean | undefined;
  /** It opens a form or a question, which keeps focus as the sheet closes. */
  opens?: boolean | undefined;
  /** A choice that waits for the server keeps the sheet open, saying so on itself. */
  keepsOpen?: boolean | undefined;
  run: () => void;
}

export interface LeadSection {
  title: string;
  items: LeadItem[];
}

/** A sheet's row: one press, 44 px, its words and what it does under them. */
function SheetRow({
  label,
  note,
  className,
  ...button
}: { label: ReactNode; note?: string | undefined } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "flex min-h-11 w-full flex-col items-start justify-center rounded-md px-3 py-1.5 text-left text-base outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
        className,
      )}
      aria-description={note}
      {...button}
    >
      {label}
      {/* The note describes the row, so its name stays its label. */}
      {note && (
        <span aria-hidden className="text-sm text-muted-foreground">
          {note}
        </span>
      )}
    </button>
  );
}

/** The lead section's rows: acts, then each group's choices under its label, marked when they hold. */
function LeadEntries({
  items,
  onChoose,
}: {
  items: LeadItem[];
  onChoose: (item: LeadItem) => void;
}) {
  // In the items' own order, each run of one group together, as the desktop menu draws them.
  const runs: { group: string | undefined; rows: LeadItem[] }[] = [];
  for (const item of items) {
    const last = runs.at(-1);
    if (last && last.group === item.group) last.rows.push(item);
    else runs.push({ group: item.group, rows: [item] });
  }
  return runs.map(({ group, rows }, i) => {
    return (
      <div
        key={`${group ?? "acts"}-${i}`}
        {...(group ? { role: "group", "aria-label": group } : {})}
        className="flex flex-col"
      >
        {group && <p className="px-3 pt-2 text-xs text-muted-foreground">{group}</p>}
        {rows.map((item) => (
          <SheetRow
            key={item.id}
            role={
              item.radio
                ? "menuitemradio"
                : item.checked !== undefined
                  ? "menuitemcheckbox"
                  : "menuitem"
            }
            aria-checked={item.checked}
            disabled={item.disabledReason !== undefined}
            className={item.destructive ? "text-destructive" : undefined}
            onClick={() => onChoose(item)}
            label={
              <span className="flex w-full items-center gap-2">
                <span className="flex-1">{item.label}</span>
                {item.checked && <CheckIcon aria-hidden className="size-4" />}
              </span>
            }
            note={item.disabledReason ?? item.detail}
          />
        ))}
      </div>
    );
  });
}

/** The arrows, Home and End move between a sheet menu's items, as a menu's do. */
function moveInMenu(event: KeyboardEvent<HTMLElement>) {
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)"),
  ];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const to =
    event.key === "ArrowDown"
      ? (at + 1) % items.length
      : event.key === "ArrowUp"
        ? (at - 1 + items.length) % items.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : undefined;
  if (to === undefined) return;
  event.preventDefault();
  items[to]?.focus();
}
