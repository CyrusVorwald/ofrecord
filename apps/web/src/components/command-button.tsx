import { Button } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ComponentProps, type ReactNode, useId, useState, useSyncExternalStore } from "react";
import { ErrorMessage } from "@/components/error-message";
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

/** The write a button sends, as `useWrite`, `useCommand` and `useMutation` return it. */
export interface SentWrite {
  isPending: boolean;
  /** Why it was refused, or null while nothing has been. */
  error?: unknown;
  /** Clears the refusal, as the next press does. */
  reset?: (() => void) | undefined;
}

/**
 * A button that sends a command: "Sending", busy, and disabled at once, a spinner after 300 ms,
 * and disabled offline. It stays focusable while disabled, so focus is not lost when pressed, and
 * names its variant, so which of a panel's buttons leads can be read. `checking` says "Checking…"
 * while what the press would send waits for its confirmation (a decision, docs/client-
 * architecture.md, The Case page). It keeps the width of its widest label, so a change of label
 * moves nothing beside it (interaction standard ST-1, review S7): "Sending" at once, the spinner in
 * its place past 300 ms; "Checking…" takes room on a button that can check, from the first time it
 * is told. A refusal of its `write` shows under it, which it names in `aria-describedby`, and the
 * next press clears it (Write paths); `showError={false}` where the screen says it elsewhere, which
 * then renders `write.error` there.
 */
export function CommandButton({
  write,
  showError = true,
  checking,
  disabled,
  children,
  onClick,
  ...props
}: ComponentProps<typeof Button> & {
  write: SentWrite;
  showError?: boolean;
  checking?: boolean | undefined;
}) {
  const pending = write.isPending;
  const online = useOnline();
  const spinner = usePendingIndicator(pending);
  const errorId = useId();
  const refused = showError && write.error ? write.error : null;
  const shown = pending ? "sending" : checking ? "checking" : "label";
  // A button that can check reserves "Checking…" from its first render that says so, and keeps
  // it, so a caller that passes `checking` only some of the time never moves the row.
  const [checks, setChecks] = useState(false);
  if (checking !== undefined && !checks) setChecks(true);
  const describedBy =
    [props["aria-describedby"], refused ? errorId : undefined].filter(Boolean).join(" ") ||
    undefined;
  const button = (
    <Button
      data-variant={props.variant ?? "default"}
      {...props}
      aria-describedby={describedBy}
      onClick={(event) => {
        if (write.error) write.reset?.();
        onClick?.(event);
      }}
      disabled={disabled || pending || checking || !online}
      focusableWhenDisabled
      aria-busy={pending || checking || undefined}
    >
      <Labels shown={shown} spinner={spinner} checks={checks}>
        {children}
      </Labels>
    </Button>
  );
  // A write that can be refused and shows its own refusal stands in a column of its own, so the
  // sentence lies under the button even in a row; whether it does is fixed for the caller, so a
  // refusal appearing never remounts the button and focus stays where the reader pressed.
  const owns = showError && "error" in write;
  const refusal = refused !== null && (
    <div id={errorId}>
      <ErrorMessage error={refused} />
    </div>
  );
  return owns ? (
    <div className="flex flex-col items-start gap-1.5">
      {button}
      {refusal}
    </div>
  ) : (
    button
  );
}

/** The button's labels in one cell: its own, "Sending" or the spinner, or "Checking…". */
function Labels({
  shown,
  spinner,
  checks,
  children,
}: {
  shown: "sending" | "checking" | "label";
  spinner: boolean;
  checks: boolean;
  children: ReactNode;
}) {
  return (
    <span className="grid">
      <span
        aria-hidden={shown !== "label" || undefined}
        className={cn(cell, shown !== "label" && "invisible")}
      >
        {children}
      </span>
      {shown !== "label" && (
        <span className={cell}>
          {shown === "sending" ? (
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
      {checks && <span aria-hidden data-reserve="Checking…" className={reserve} />}
    </span>
  );
}
