import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { isSignedOut, signInHere } from "@/lib/session";

/** A failure shown where it happened: the server's message and the request's reference. */
export function ErrorMessage({ error }: { error: unknown }) {
  const queryClient = useQueryClient();
  const known = error instanceof ApiError;
  return (
    <div role="alert" className="flex flex-col gap-0.5 text-sm">
      {isSignedOut(error) ? (
        <p className="text-destructive">
          Your session ended.{" "}
          <a
            href={signInHere(queryClient)}
            target="_blank"
            rel="noopener"
            className="underline underline-offset-4"
          >
            Sign in again
          </a>
          , then send this.
        </p>
      ) : (
        <p className="text-destructive">
          {known ? error.message : "Something went wrong. Reload the page and try again."}
        </p>
      )}
      {known && error.requestId && (
        <p className="text-xs text-muted-foreground">
          Reference <span className="font-mono select-all">{error.requestId}</span>
        </p>
      )}
    </div>
  );
}
