import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { TabView } from "@/components/teams/tab-view";
import { fromTeams, signInFromTeams, type TabState, tabTarget } from "@/lib/teams-tab";

/**
 * OfRecord's tab in Teams (ADR 0014, Boundary installs): the one page Teams may frame. It signs the
 * person in through Teams single sign-on, then goes to My work, the Inbox, or the page an activity
 * feed entry named, inside the frame, so no other page is ever loaded into Teams by address.
 */
export const Route = createFileRoute("/teams")({
  validateSearch: (search: Record<string, unknown>): { view?: string; host?: string } => ({
    ...(typeof search.view === "string" ? { view: search.view } : {}),
    ...(typeof search.host === "string" ? { host: search.host } : {}),
  }),
  component: TeamsTab,
});

function TeamsTab() {
  const { view, host } = Route.useSearch();
  const router = useRouter();
  const [state, setState] = useState<TabState>({ kind: "opening" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (attempt < 0) return;
    // Teams loads the tab by the manifest's address, which carries `host=teams`; any other load
    // is a browser, which goes straight to OfRecord without waiting on Teams (wave 7, ET-12).
    if (!fromTeams(host)) {
      router.history.replace(tabTarget(view ?? null, undefined));
      return;
    }
    let current = true;
    signInFromTeams(view ?? null).then(
      (next) => {
        if (!current) return;
        if (typeof next === "string") router.history.replace(next);
        else setState(next);
      },
      () => current && setState({ kind: "failed" }),
    );
    return () => {
      current = false;
    };
  }, [view, host, router, attempt]);
  return (
    <TabView
      state={state}
      onRetry={() => {
        setState({ kind: "opening" });
        setAttempt((n) => n + 1);
      }}
    />
  );
}
