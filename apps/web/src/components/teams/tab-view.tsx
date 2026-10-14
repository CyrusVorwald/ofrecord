import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import type { TabState } from "@/lib/teams-tab";

/**
 * What OfRecord's tab in Teams shows before it opens the page (ADR 0014, Boundary installs): one
 * line while Teams signs the person in; outside Teams, that the tab is Teams' and a link to
 * OfRecord; a person Teams knows but OfRecord does not, the server's sentence and sign-in in the
 * browser, which opens outside Teams; a failure, Try again. Centred, quiet, one action at most.
 */
export function TabView({ state, onRetry }: { state: TabState; onRetry: () => void }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4 text-center text-sm">
      {state.kind === "opening" && (
        <p role="status" className="text-muted-foreground">
          Opening OfRecord…
        </p>
      )}
      {state.kind === "outside" && (
        <>
          <p>This page is OfRecord's tab in Microsoft Teams.</p>
          <a href="/work" className={buttonVariants({ touch: true })}>
            Open OfRecord
          </a>
        </>
      )}
      {state.kind === "unknown" && (
        <>
          <p className="max-w-md text-pretty">{state.message}</p>
          <a
            href="/auth/sign-in?return_to=%2Fwork"
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ touch: true })}
          >
            Sign in to OfRecord
          </a>
        </>
      )}
      {state.kind === "failed" && (
        <>
          <p role="alert">OfRecord could not sign you in from Teams.</p>
          <Button touch variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </>
      )}
    </main>
  );
}
