import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { textLink } from "@/components/tab-link";
import { ApiError, isTransient, worthTryingSoon } from "@/lib/api";
import { useAnswer } from "@/lib/form-answer";
import { useAfter } from "@/lib/pending";
import { isSignedOut, signInHere } from "@/lib/session";

/** The answers that are the reader's own to act on, which have nothing to report. */
const readersOwn =
  "refused invalid not_permitted not_signed_in in_flight conflict too_many_requests".split(" ");

/**
 * Whether a failed read offers Try again: any transient failure but a limit's 429 that names no
 * wait, or one past 5 s, which a press at once would only meet again (`worthTryingSoon`). A 503
 * keeps it whatever it names: the press is the reader's choice, and only the automatic retry waits.
 */
const offersTryAgain = (error: unknown) =>
  isTransient(error) && (error.status !== 429 || worthTryingSoon(error));

/** When each part's placeholder first showed, by what it loads, and when it last left the page. */
const starts = new Map<string, { at: number; left?: number }>();

/**
 * When the placeholder for `what` began: kept across a remount within a moment (its parent drawn
 * again, a Suspense fallback shown anew), so its 350 ms wait and what follows run once, never
 * again from zero, and it never blinks out and back (review S5).
 */
function useStartedAt(what: string) {
  const [at] = useState(() => {
    const was = starts.get(what);
    const now = performance.now();
    return was && (was.left === undefined || now - was.left < 200) ? was.at : now;
  });
  useEffect(() => {
    starts.set(what, { at });
    return () => {
      starts.set(what, { at, left: performance.now() });
    };
  }, [what, at]);
  return at;
}

/** The keys of a placeholder's rows, as many as a part's placeholder stands for. */
const ROWS = ["a", "b", "c", "d", "e", "f", "g", "h"];

/**
 * A part's read not yet answered (interaction standard ST-5): why it failed, or, while it is out, a
 * placeholder read as loading `what`, the box of what most often replaces it (`lines` rows of a
 * list, 36 px each, or one line of text), held from the first instant so the arrival shifts
 * nothing. It shows nothing for 350 ms, then quiet static blocks that never pulse; the caller
 * keeps it for at least 500 ms once shown by reading its data through `useHeld`.
 */
export function Pending({
  error,
  what,
  lines = 2,
  rows = "one",
  text = false,
}: {
  error: unknown;
  /** What loads, a noun read after "Loading the": "audit log", never a clause. */
  what: string;
  /** Rows of a list it stands for. */
  lines?: number;
  /** The rows' shape, as the row standard draws them: one line, 44 px, or two, 56 px (VS-1, VS-1a). */
  rows?: "one" | "two";
  /** One line of text it stands for, as a sentence that says there is nothing yet. */
  text?: boolean;
}) {
  const late = useAfter(Math.max(0, 350 - (performance.now() - useStartedAt(what))));
  if (error) return <ErrorMessage error={error} />;
  return (
    <div aria-busy="true" className={cn("flex flex-col", text && "gap-2")}>
      <span className="sr-only">Loading the {what}</span>
      {text ? (
        <Skeleton className={cn("h-5 w-full animate-none", !late && "invisible")} />
      ) : (
        ROWS.slice(0, lines).map((row) => (
          // The size of the row that replaces it, so nothing moves when it does (ST-5).
          <div key={row} className={cn("py-1", rows === "two" ? "h-14" : "h-11")}>
            <Skeleton className={cn("h-full w-full animate-none", !late && "invisible")} />
          </div>
        ))
      )}
    </div>
  );
}

/**
 * A failure shown where it happened: the server's message, then `children`, such as a way to act
 * on it, and, but for the reader's own, the request's reference. Announced as it arrives.
 */
export function ErrorMessage({ error, children }: { error: unknown; children?: ReactNode }) {
  return (
    <div role="alert" className="flex flex-col gap-0.5 text-sm">
      <ErrorLines error={error}>{children}</ErrorLines>
    </div>
  );
}

/**
 * `ErrorMessage`'s lines with no role of their own, for a box that is already the one alert (the
 * error summary), so no alert is drawn inside another.
 */
export function ErrorLines({ error: shown, children }: { error: unknown; children?: ReactNode }) {
  // A refusal the browser made shows what the server's dry run added once it answers.
  const error = useAnswer(shown);
  const known = error instanceof ApiError;
  const toReport = known && !readersOwn.includes(error.code);
  return (
    <>
      <p className="text-destructive">
        {isSignedOut(error) ? (
          <>
            Your session ended. <SignInAgain />, then try again.
          </>
        ) : known ? (
          error.message
        ) : (
          "Something went wrong. Reload the page and try again."
        )}
        {children && <> {children}</>}
      </p>
      {/* What the server's dry run refused beside the browser's problems (owner, 24 October). */}
      {known && error.also && <p className="text-destructive">{error.also.message}</p>}
      {toReport && error.requestId && (
        <p className="text-xs text-muted-foreground">
          Reference <span className="font-mono select-all">{error.requestId}</span>
        </p>
      )}
    </>
  );
}

/**
 * A page's read that failed, in place of its content. Its heading is the page's when `level` is
 * 1, else it sits under the page's own, and at 3 under a section's own heading, as a pane's. Where
 * trying again can help, a failure of the network or the server's own, or a limit whose wait is 5 s
 * or less, `retry` puts a Try again button under it, as Slack offers Resend only when a resend can
 * work; a limit with no wait or a longer one shows only the server's sentence, which says when. It
 * reads "Trying again" while the read is out.
 */
export function LoadError({
  what,
  error,
  level = 2,
  className,
  retry,
}: {
  what: string;
  error: unknown;
  level?: 1 | 2 | 3;
  className?: string;
  retry?: (() => unknown) | undefined;
}) {
  const Heading = `h${level}` as const;
  const [trying, setTrying] = useState(false);
  const again = async () => {
    setTrying(true);
    try {
      await retry?.();
    } finally {
      setTrying(false);
    }
  };
  return (
    <div className={cn("flex flex-col items-start gap-2 px-4 py-6 md:px-8", className)}>
      <Heading className="text-sm font-medium">{what} could not be loaded</Heading>
      <ErrorMessage error={error} />
      {retry && offersTryAgain(error) && (
        <Button variant="outline" size="sm" touch disabled={trying} onClick={again}>
          {trying ? "Trying again" : "Try again"}
        </Button>
      )}
    </div>
  );
}

/** A route's read that failed: `LoadError`, whose Try again reads the route again. */
export function RouteLoadError(props: Omit<Parameters<typeof LoadError>[0], "retry">) {
  const router = useRouter();
  return <LoadError {...props} retry={() => router.invalidate()} />;
}

/** Sign-in in a new tab, coming back to the page as it is when pressed. */
export function SignInAgain() {
  const queryClient = useQueryClient();
  return (
    <a
      href={signInHere(queryClient)}
      target="_blank"
      rel="noopener"
      onClick={(event) => {
        event.currentTarget.href = signInHere(queryClient);
      }}
      className={textLink}
    >
      Sign in again
    </a>
  );
}
