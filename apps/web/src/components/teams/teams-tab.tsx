import { useEffect, useEffectEvent, useState } from "react";
import { fromTeams, signInFromTeams, type TabState, tabTarget } from "@/lib/teams-tab";
import { TabView } from "./tab-view";

/**
 * OfRecord's tab in Teams (ADR 0014, Boundary installs): signs the person in through Teams single
 * sign-on, then goes to My work, the Inbox, or the page an activity feed entry named, by `go`,
 * which replaces the address inside the frame. Try again opens the tab afresh, as a new mount.
 */
export function TeamsTab({
  view,
  host,
  go,
}: {
  view: string | undefined;
  host: string | undefined;
  go: (to: string) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  return (
    <Opening
      key={attempt}
      view={view}
      host={host}
      go={go}
      onRetry={() => setAttempt((n) => n + 1)}
    />
  );
}

/** One attempt to open the tab: Opening until Teams answers, then the page, or why not. */
function Opening({
  view,
  host,
  go,
  onRetry,
}: {
  view: string | undefined;
  host: string | undefined;
  go: (to: string) => void;
  onRetry: () => void;
}) {
  const [state, setState] = useState<TabState>({ kind: "opening" });
  // The route passes a new `go` on each render; a render alone never signs in again.
  const goTo = useEffectEvent((to: string) => go(to));
  useEffect(() => {
    // Teams loads the tab by the manifest's address, which carries `host=teams`; any other load
    // is a browser, which goes straight to OfRecord without waiting on Teams (wave 7, ET-12).
    if (!fromTeams(host)) {
      goTo(tabTarget(view ?? null, undefined));
      return;
    }
    let current = true;
    signInFromTeams(view ?? null).then(
      (next) => {
        if (!current) return;
        if (typeof next === "string") goTo(next);
        else setState(next);
      },
      () => current && setState({ kind: "failed" }),
    );
    return () => {
      current = false;
    };
  }, [view, host]);
  return <TabView state={state} onRetry={onRetry} />;
}
