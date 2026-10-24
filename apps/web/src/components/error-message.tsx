import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { textLink } from "@/components/tab-link";
import { ApiError, isTransient } from "@/lib/api";
import { useAnswer } from "@/lib/form-answer";
import { isSignedOut, signInHere } from "@/lib/session";

/** The answers that are the reader's own to act on, which have nothing to report. */
const readersOwn = "refused invalid not_permitted not_signed_in in_flight conflict".split(" ");

/** A read not yet answered: why it failed, or, while it is out, a placeholder read as loading `what`. */
export function Pending({ error, what }: { error: unknown; what: string }) {
  if (error) return <ErrorMessage error={error} />;
  return (
    <div aria-busy="true" className="flex flex-col gap-2">
      <span className="sr-only">Loading the {what}</span>
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
    </div>
  );
}

/**
 * A failure shown where it happened: the server's message, then `children`, such as a way to act
 * on it, and, but for the reader's own, the request's reference.
 */
export function ErrorMessage({ error: shown, children }: { error: unknown; children?: ReactNode }) {
  // A refusal the browser made shows what the server's dry run added once it answers.
  const error = useAnswer(shown);
  const known = error instanceof ApiError;
  const toReport = known && !readersOwn.includes(error.code);
  return (
    <div role="alert" className="flex flex-col gap-0.5 text-sm">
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
    </div>
  );
}

/**
 * A page's read that failed, in place of its content. Its heading is the page's when `level` is
 * 1, else it sits under the page's own. Where trying again can help, a failure of the network or
 * the server's own, `retry` puts a Try again button under it, as Slack offers Resend only when a
 * resend can work; it reads "Trying again" while the read is out.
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
  level?: 1 | 2;
  className?: string;
  retry?: (() => unknown) | undefined;
}) {
  const Heading = level === 1 ? "h1" : "h2";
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
      {retry && isTransient(error) && (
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
