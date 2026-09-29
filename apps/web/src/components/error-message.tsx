import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { isSignedOut, signInHere } from "@/lib/session";

/** The answers that are the reader's own to act on, which have nothing to report. */
const readersOwn: string[] = ["refused", "invalid", "not_permitted", "not_signed_in", "in_flight"];

/**
 * A failure shown where it happened: the server's message and, but for the reader's own, the
 * request's reference.
 */
export function ErrorMessage({ error }: { error: unknown }) {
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
      </p>
      {toReport && error.requestId && (
        <p className="text-xs text-muted-foreground">
          Reference <span className="font-mono select-all">{error.requestId}</span>
        </p>
      )}
    </div>
  );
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
      className="underline underline-offset-4"
    >
      Sign in again
    </a>
  );
}
