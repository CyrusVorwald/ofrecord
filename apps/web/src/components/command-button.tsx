import { Button } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ComponentProps, useRef, useSyncExternalStore } from "react";
import { useOnline } from "@/lib/online";
import { usePendingIndicator } from "@/lib/pending";

export const OFFLINE_REASON = "You are offline. Changes need a connection.";

/** Calls `listener` as focus moves anywhere in the document. */
const onFocusMove = (listener: () => void) => {
  document.addEventListener("focusin", listener);
  document.addEventListener("focusout", listener);
  return () => {
    document.removeEventListener("focusin", listener);
    document.removeEventListener("focusout", listener);
  };
};

/** Whether the element with focus names `id` among what describes it. */
const describesFocus = (id: string) =>
  document.activeElement?.getAttribute("aria-describedby")?.split(" ").includes(id) ?? false;

/**
 * Offline, the line that says why a control is disabled, which the control names by `id`. The
 * shell's pill says the screen is offline, once, as Linear's does, so the line shows only at the
 * control just used, the one with focus, which stays focusable while disabled; elsewhere it is
 * there for assistive technology alone, as the control's description.
 */
export function OfflineNote({ id, children = OFFLINE_REASON }: { id: string; children?: string }) {
  const online = useOnline();
  const used = useSyncExternalStore(
    onFocusMove,
    () => describesFocus(id),
    () => false,
  );
  if (online) return null;
  return (
    <p id={id} className={cn("text-sm text-muted-foreground", !used && "sr-only")}>
      {children}
    </p>
  );
}

/** One label's cell: every label sits in the same one, so the widest sets the button's width. */
const cell = "col-start-1 row-start-1 flex items-center justify-center gap-1.5";
const reserve = "invisible col-start-1 row-start-1 h-0 overflow-hidden";

/**
 * A button that sends a command: "Sending", busy, and disabled at once, a spinner after 300 ms,
 * and disabled offline. It stays focusable while disabled, so focus is not lost when pressed, and
 * names its variant, so which of a panel's buttons leads can be read. `checking` says "Checking…"
 * while what the press would send waits for its confirmation (a decision, docs/client-
 * architecture.md, The Case page). It keeps the width of its widest label, so a change of label
 * moves nothing beside it (interaction standard ST-1, review S7): "Sending" at once, the spinner in
 * its place past 300 ms; "Checking…" takes room on a button that can check, from the first time it
 * is told.
 */
export function CommandButton({
  pending,
  checking,
  disabled,
  children,
  ...props
}: ComponentProps<typeof Button> & { pending: boolean; checking?: boolean | undefined }) {
  const online = useOnline();
  const spinner = usePendingIndicator(pending);
  const shown = pending ? "sending" : checking ? "checking" : "label";
  // A button that can check reserves "Checking…" from its first render that says so, and keeps
  // it, so a caller that passes `checking` only some of the time never moves the row.
  const checks = useRef(false);
  if (checking !== undefined) checks.current = true;
  return (
    <Button
      data-variant={props.variant ?? "default"}
      {...props}
      disabled={disabled || pending || checking || !online}
      focusableWhenDisabled
      aria-busy={pending || checking || undefined}
    >
      <span className="grid">
        <span
          aria-hidden={shown !== "label" || undefined}
          className={cn(cell, shown !== "label" && "invisible")}
        >
          {children}
        </span>
        {shown !== "label" && (
          <span className={cell}>
            {pending ? (
              // "Sending" at once; past 300 ms the spinner takes its place in the same box, the
              // word kept for assistive technology, so nothing reaches past the button's edge.
              spinner ? (
                <>
                  <Spinner aria-hidden />
                  <span className="sr-only">Sending</span>
                </>
              ) : (
                "Sending"
              )
            ) : (
              "Checking…"
            )}
          </span>
        )}
        {/* The other labels' widths, held by text no reader and no textContent sees. */}
        <span aria-hidden data-reserve="Sending" className={reserve} />
        {checks.current && <span aria-hidden data-reserve="Checking…" className={reserve} />}
      </span>
    </Button>
  );
}
