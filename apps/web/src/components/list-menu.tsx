import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Spinner } from "@ofrecord/ui/components/spinner";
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
 * CSV, the audit package, the list as of a date. On a phone it is the shared menu's popover, as every
 * menu is today; a sheet there (CT-7) is the quality sweep's change to the shared menu. Each item is
 * an action of the registry, so the palette and `?` list it; from the palette, the item is pressed
 * in the opened menu, so what it says shows in one place.
 */
export function ListMenu({
  label,
  group,
  items,
  triggerRef,
}: {
  /** The control's name, "Case list actions". */
  label: string;
  /** The palette group its acts are listed under: the list's name. */
  group: string;
  items: ListMenuItem[];
  /** The "…" itself, which a form an item opens is anchored to. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const online = useOnline();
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
        {items.map((item) => (
          <MenuEntry
            key={item.id}
            item={item}
            reason={reasonOf(item)}
            out={pending === item.id}
            waiting={pending !== null && pending !== item.id}
            error={refused?.id === item.id ? refused.error : undefined}
            onPress={() => press(item)}
          />
        ))}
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
