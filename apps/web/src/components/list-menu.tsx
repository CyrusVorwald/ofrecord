import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { MoreHorizontalIcon } from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import { OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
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
 * CSV, the audit package, the list as of a date. On a phone it is the shared menu's sheet from the
 * bottom (CT-7), with its history entry, which leads with the current View's acts where the list
 * passes them (review S9, I2). Each item is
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
  const reasonOf = (item: ListMenuItem) =>
    item.disabledReason ?? (item.sends && !online ? OFFLINE_REASON : undefined);
  const press = (item: ListMenuItem) => {
    if (pending || reasonOf(item)) return;
    setRefused(null);
    opening.current = item.opens === true;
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
    />
  ));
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
        {phone && lead && (
          // The View's own acts, under its name, before the list's (review R2-N5).
          <DropdownMenuGroup aria-label={lead.title}>
            <DropdownMenuLabel className="text-sm font-medium text-foreground">
              {lead.title}
            </DropdownMenuLabel>
            {leadSections(lead.items).map((section, i) => (
              <LeadMenuSection
                key={section.group ?? `acts-${i}`}
                section={section}
                first={i === 0}
                onChoose={(item) => {
                  opening.current = item.opens === true;
                  item.run();
                }}
              />
            ))}
          </DropdownMenuGroup>
        )}
        {phone && lead && <DropdownMenuSeparator />}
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
}: {
  item: ListMenuItem;
  reason: string | undefined;
  out: boolean;
  waiting: boolean;
  error: unknown;
  onPress: () => void;
}) {
  const note = reason ?? item.detail;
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
  /** It must act inside the press, as Copy link writes the clipboard (iOS allows it only so). */
  inGesture?: boolean | undefined;
  run: () => void;
}

export interface LeadSection {
  title: string;
  items: LeadItem[];
}

/** Lead items in runs: the acts alone, and each group's choices under its label. */
export function leadSections<Item extends LeadItem>(items: Item[]) {
  const sections: { group?: string | undefined; items: Item[] }[] = [];
  for (const item of items) {
    const last = sections.at(-1);
    if (last && last.group === item.group && !item.destructive && !last.items[0]?.destructive)
      last.items.push(item);
    else sections.push({ group: item.group, items: [item] });
  }
  return sections;
}

/**
 * One run of lead items as a menu's: acts as items, a group's choices as checkbox or radio items
 * under its label, what each does under its words. The View's own menu draws its items with it
 * too, so the phone's "…" and the menu beside the tab say them the same way.
 */
export function LeadMenuSection({
  section,
  first,
  onChoose = (item) => item.run(),
}: {
  section: ReturnType<typeof leadSections>[number];
  first: boolean;
  onChoose?: (item: LeadItem) => void;
}) {
  const body = section.items.map((item) => {
    const note = item.disabledReason ?? item.detail;
    // The note describes the item, so its name stays its label.
    const words = (
      <span className="flex flex-col">
        <span>{item.label}</span>
        {note && (
          <span aria-hidden className="text-xs text-muted-foreground">
            {note}
          </span>
        )}
      </span>
    );
    if (item.radio)
      return (
        <DropdownMenuRadioItem
          key={item.id}
          aria-description={note}
          value={item.id}
          disabled={item.disabledReason !== undefined}
          // A choice that asks first closes the menu for its question; sharing keeps it open.
          closeOnClick={item.opens === true}
        >
          {words}
        </DropdownMenuRadioItem>
      );
    if (item.checked !== undefined)
      return (
        <DropdownMenuCheckboxItem
          key={item.id}
          checked={item.checked}
          disabled={item.disabledReason !== undefined}
          onCheckedChange={() => onChoose(item)}
        >
          {words}
        </DropdownMenuCheckboxItem>
      );
    return (
      <DropdownMenuItem
        key={item.id}
        aria-description={note}
        disabled={item.disabledReason !== undefined}
        variant={item.destructive ? "destructive" : "default"}
        // Copy link writes the clipboard, which iOS allows only inside the tap (CT-7, S14).
        {...(item.inGesture ? { "data-in-gesture": "" } : {})}
        closeOnClick={item.keepsOpen !== true}
        onClick={() => onChoose(item)}
      >
        {words}
      </DropdownMenuItem>
    );
  });
  const radios = section.items.filter((i) => i.radio);
  return (
    <>
      {!first && <DropdownMenuSeparator />}
      <DropdownMenuGroup>
        {section.group && <DropdownMenuLabel>{section.group}</DropdownMenuLabel>}
        {radios.length ? (
          <DropdownMenuRadioGroup
            value={radios.find((i) => i.checked)?.id ?? ""}
            onValueChange={(id: string) => {
              const item = radios.find((i) => i.id === id);
              if (item) onChoose(item);
            }}
          >
            {body}
          </DropdownMenuRadioGroup>
        ) : (
          body
        )}
      </DropdownMenuGroup>
    </>
  );
}
