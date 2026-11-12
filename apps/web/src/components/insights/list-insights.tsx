import { CHOOSE_A_STAGE, measures } from "@ofrecord/schemas/insights";
import { allOf, type QueryCondition, type QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import type { MenuAction } from "@/components/actions-menu";
import { SidePanel } from "@/components/layers";
import { ConfirmDefault } from "@/components/views/confirm-default";
import { useWide } from "@/hooks/use-wide";
import { bind, ESCAPE_RANK, EXPAND_KEY, useActions } from "@/lib/actions";
import {
  type CasesSearch,
  isDrill,
  type ListDisplay,
  treeOf,
  type View,
  withTree,
} from "@/lib/case-list";
import { copyLink } from "@/lib/copy-link";
import { type Reading, setDefaultLabel, useOwnReading, useSetDefault } from "@/lib/display";
import {
  decodeReading,
  encodeReading,
  firstReading,
  type Insight,
  type InsightInput,
  insightInput,
  percentilesOf,
  saveInsightCsv,
  useInsight,
  withListCases,
} from "@/lib/insights";
import { apple } from "@/lib/platform";
import type { ListField } from "@/lib/query-fields";
import { mayExport, useSession } from "@/lib/session";
import type { Project } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { refusedSentence, useShown, useWrite } from "@/lib/writes";
import { casesTree, drillRows } from "./drill-rows";
import { InsightsPane } from "./insights-pane";
import type { QueryRun } from "./kept-run";

/**
 * Insights on the case list (docs/client/lists.md, Insights): the reading is the address's
 * when a link carries one (Linear's `?insights=`, applied without saving), else the reader's own
 * over the View's default; a change is the reader's own. A number that leaves the screen (a copied
 * link, an export, Keep this run) is kept as a query run first (owner, 2026-10-15).
 */
interface ListProps {
  /** The Project whose case list it reads, as the route holds it. */
  project: Project;
  view: View;
  search: CasesSearch;
  display: ListDisplay;
  fields: ListField[];
  go: (next: CasesSearch, options?: { replace?: boolean }) => void;
}

function ListInsights({
  project,
  view,
  search,
  display,
  fields,
  go,
  fullscreen,
  onFullscreen,
}: ListProps & { fullscreen: boolean; onFullscreen: (full: boolean) => void }) {
  const navigate = useNavigate();
  const own = useOwnReading(project.id, view, firstReading);
  const linked = search.insights && search.insights !== OPEN ? search.insights : undefined;
  const reading = (linked && decodeReading(linked)) || own.reading;
  const input = (r: Reading) => insightInput(project.id, search, display, r);
  // Time in stage reads only once a stage is chosen, as the pane does (CMP-9).
  const unstaged = measures[reading.measure].stages === true && !reading.stages?.length;
  const shown = useInsight(input(reading), !unstaged);
  // The reading the screen shows, with its answer: the last one read, which stays on screen while a
  // changed reading is read. Set as its answer arrives, once per answer (React's adjusting state
  // while rendering), so what leaves the screen acts on what the reader sees.
  const [shownReading, setShownReading] = useState<ShownReading | null>(null);
  if (shown.data && !shown.isPlaceholderData && shown.data !== shownReading?.answer)
    setShownReading({ reading, input: input(reading), answer: shown.data });
  // Only while an answer is on screen, the last one kept or the reading's own.
  const onScreen = shown.data ? shownReading : null;
  const runs = useRuns(project.id);
  const wide = useWide();
  /**
   * A bar narrows the list, or clears it; on a phone the pane, a sheet over the list, closes, so
   * the narrowed list and its chip are what the person sees (review S5).
   */
  const onDrill = (drill: QueryCondition | null) => {
    const { drill: _was, insights: open, ...rest } = search;
    go({ ...rest, ...(wide ? { insights: open } : {}), ...(drill ? { drill } : {}) });
  };
  /** A mark's drill joined to the list's filter, closing the pane on a phone as a bar does. */
  const onFilter = (drill: QueryFilter) => {
    const { drill: _was, insights: open, ...rest } = search;
    go(withTree({ ...rest, ...(wide ? { insights: open } : {}) }, allOf(treeOf(rest), drill)));
  };
  const onReading = (next: Reading) => {
    own.change(next);
    runs.forget();
    // A bar of another measure or slice is no bar of this one: its narrowing goes (review N12).
    const moved = next.measure !== reading.measure || next.slice !== reading.slice;
    const { drill: _gone, ...kept } = search;
    const base = moved && search.drill ? kept : search;
    if (linked) go({ ...base, insights: OPEN }, { replace: true });
    else if (base !== search) go(base, { replace: true });
  };
  // Reached only once the reading is read, its items disabled until then (`waitingFor`).
  const keepThen = async (why: "kept" | "copied" | "exported") => {
    if (!onScreen) throw new Error("The insight is not read yet.");
    return runs.keep({ ...onScreen.input, as_of: onScreen.answer.as_of, why });
  };
  const paneShown = useShown();
  const [confirming, setConfirming] = useState(false);
  // The reader's own reading goes back to the View's once the server agreed, and the question
  // stays open until then, a refusal said inside it.
  const setDefault = useSetDefault(project.id, project.name, view.row, () => {
    own.reset();
    setConfirming(false);
  });
  const session = useSession();
  const menu = useMenu({
    exports: mayExport(session, project.id),
    view,
    reading,
    own,
    onReading,
    keepThen,
    waiting: waitingFor(unstaged, onScreen, shown.error),
    leaving: (run) => leaving(paneShown, run),
    shown: onScreen,
    // The last refusal goes as the question is asked again.
    onSetDefault: setDefault.setDefault
      ? () => {
          setDefault.reset();
          setConfirming(true);
        }
      : undefined,
    fullscreen,
    onFullscreen,
  });
  useActions([
    {
      id: "insights-fullscreen",
      label: fullscreen ? "Exit fullscreen insights" : "Fullscreen insights",
      group: "View",
      key: FULLSCREEN_KEY,
      scope: "page",
      kind: "navigate",
      run: () => onFullscreen(!fullscreen),
    },
    {
      id: "insights-fullscreen-exit",
      label: "Exit fullscreen insights",
      key: bind("Escape"),
      scope: "page",
      kind: "navigate",
      rank: ESCAPE_RANK.chosen,
      enabled: fullscreen,
      run: () => onFullscreen(false),
    },
  ]);
  return (
    <>
      <ConfirmDefault
        open={confirming}
        onOpenChange={setConfirming}
        what="insight"
        chose="The measure, slice, segment, and display you chose"
        whom={setDefault.defaultFor}
        pending={setDefault.pending}
        error={setDefault.error}
        onConfirm={() =>
          view.row && setDefault.setDefault?.({ ...view.row.definition, insight: reading })
        }
      />
      <InsightsPane
        fullscreen={fullscreen}
        projectSlug={project.slug}
        reading={reading}
        onReading={onReading}
        input={input}
        attributes={fields.filter((f) => f.attribute)}
        menu={menu}
        run={runs.actions}
        onOpenCase={(caseId) =>
          void navigate({
            to: "/projects/$projectSlug/cases/$caseId",
            params: { projectSlug: project.slug, caseId },
          })
        }
        drill={search.drill}
        onDrill={onDrill}
        rowsOf={drillRows(project.id, search, display)}
        onOpenList={(subject, drill) => {
          if (subject === "cases") {
            // From fullscreen, the list beside it narrowed as a bar does, never its View (S4).
            onFullscreen(false);
            // A bar's one value narrows the list as its drill chip (R2-3); a date bucket of a
            // built-in time and "Other" of Stage join the list's filter as chips that name them,
            // as Linear's drill filters its list (R2-20, web-16). No other case mark offers it
            // (`opensTheList`).
            if (isDrill(drill)) onDrill(drill);
            else onFilter(drill);
            return;
          }
          void navigate({
            to:
              subject === "decisions"
                ? "/projects/$projectSlug/decisions"
                : "/projects/$projectSlug/requirements",
            params: { projectSlug: project.slug },
            search: {
              // The cases the reading counts, the display's finished window too (review S2).
              filter: withListCases(casesTree(search, display), drill),
            },
          });
        }}
        onClose={() => {
          const { insights: _closed, ...rest } = search;
          go(rest);
        }}
      />
    </>
  );
}

/**
 * Expand's key (`EXPAND_KEY`, lib/actions.ts): ⌃⇧F on a Mac, Linear's own, and Alt Shift K
 * elsewhere, where Ctrl Shift F opens Firefox's Add-ons Manager.
 */
const FULLSCREEN_KEY = EXPAND_KEY;

/** A reading on screen, the input it was read with, and its answer. */
interface ShownReading {
  reading: Reading;
  input: InsightInput;
  answer: Insight;
}

/** The address's word for an open pane showing the reader's own reading. */
const OPEN = "open";

/** The kept run of the reading shown, keeping and replaying. */
function useRuns(projectId: string) {
  const [kept, setKept] = useState<QueryRun | null>(null);
  const [replayed, setReplayed] = useState<string | null>(null);
  const keep = useWrite("keep-query-run", { invalidates: [] });
  const replay = useWrite("replay-query-run", { invalidates: [] });
  return {
    async keep(input: InsightInput & { as_of: string; why: "kept" | "copied" | "exported" }) {
      const run = await keep.mutateAsync(input);
      setKept(run);
      setReplayed(null);
      return run;
    },
    forget() {
      setKept(null);
      setReplayed(null);
    },
    actions: {
      kept,
      replayed,
      replaying: replay.isPending,
      onReplay: () => {
        if (!kept) return;
        replay.mutate(
          { project_id: projectId, query_run_id: kept.id },
          { onSuccess: (out) => setReplayed(out.sentence) },
        );
      },
    },
  };
}

/**
 * Why what leaves the screen cannot yet: no stage chosen for time in stage, a reading that could
 * not be read, or one still being read; nothing once the reading is in.
 */
function waitingFor(unstaged: boolean, shown: ShownReading | null, error: unknown) {
  if (unstaged) return CHOOSE_A_STAGE;
  if (shown) return undefined;
  return error ? "The insight could not be read." : "The insight is still loading.";
}

/**
 * A menu item's act, its refusal said in a toast: the menu has closed, so there is nowhere else
 * (lib/copy-link.ts says the same for Copy link), and no rejection is left unhandled. Said only
 * while the pane is shown, since a write whose pane has gone says its own (`useWrite`).
 */
const leaving =
  (shown: { current: boolean }, run: () => Promise<void>) => async (): Promise<void> => {
    try {
      await run();
    } catch (error) {
      if (shown.current) say(refusedSentence(error));
    }
  };

/** The pane's "⋯" menu: what leaves the screen, the percentiles, and the reading's default. */
function useMenu({
  exports,
  view,
  reading,
  own,
  onReading,
  keepThen,
  waiting,
  leaving,
  shown,
  onSetDefault,
  fullscreen,
  onFullscreen,
}: {
  /** Whether the reader may export, which Export CSV needs (owner, 27 October). */
  exports: boolean;
  view: View;
  reading: Reading;
  own: ReturnType<typeof useOwnReading>;
  onReading: (r: Reading) => void;
  keepThen: (why: "kept" | "copied" | "exported") => Promise<QueryRun>;
  /** Why what leaves the screen waits, until the reading is read. */
  waiting: string | undefined;
  /** An item's act, its refusal said. */
  leaving: (run: () => Promise<void>) => () => Promise<void>;
  /** The reading on screen with its answer, which Copy link and Export CSV act on. */
  shown: ShownReading | null;
  /** Asks to make the reading the View's; absent where the reader may not change the View. */
  onSetDefault: (() => void) | undefined;
  fullscreen: boolean;
  onFullscreen: (full: boolean) => void;
}): MenuAction[] {
  const all = percentilesOf(reading).length > 2;
  const actions: MenuAction[] = [
    {
      label: "Copy link",
      inGesture: true,
      disabledReason: waiting,
      // The clipboard is written within the press, the link promised while its run is kept,
      // which Safari asks of a copy (lib/copy-link.ts); a refused keep is said once, by `leaving`.
      run: leaving(async () => {
        const href = keepThen("copied").then(() => {
          const url = new URL(window.location.href);
          url.searchParams.set("insights", encodeReading(shown?.reading ?? reading));
          return url.href;
        });
        await copyLink(href, "this insight");
      }),
    },
    {
      label: "Keep this run",
      disabledReason: waiting,
      // Said once the run is kept, never before.
      run: leaving(async () => {
        await keepThen("kept");
        say("Kept this run.");
      }),
    },
  ];
  if (exports)
    actions.push({
      label: "Export CSV",
      disabledReason: waiting,
      run: leaving(async () => {
        const run = await keepThen("exported");
        if (shown) saveInsightCsv(`insight-${run.id}.csv`, shown.answer);
      }),
    });
  if (reading.measure === "time_to_decide" || reading.measure === "time_open")
    actions.push({
      label: all ? "Show the median and 90th only" : "Show the 25th, 75th, and 95th too",
      run: () => onReading({ ...reading, percentiles: all ? [50, 90] : [25, 50, 75, 90, 95] }),
    });
  if (reading.measure === "time_to_decide" || reading.measure === "time_open")
    actions.push({
      label: reading.log ? "Use a linear scale" : "Use a log scale",
      run: () => onReading({ ...reading, log: !reading.log }),
    });
  actions.push({
    label: fullscreen ? "Exit fullscreen" : "Fullscreen",
    run: () => onFullscreen(!fullscreen),
  });
  if (onSetDefault)
    actions.push({ label: setDefaultLabel(view.row?.is_shared), run: onSetDefault });
  if (own.differs) actions.push({ label: "Reset to default", run: own.reset });
  return actions;
}

/**
 * ⌘⇧I, Linear's key for its Insights tab; Alt I off a Mac, where Ctrl Shift I opens the browser's
 * developer tools and Alt Shift I Chrome's and Edge's feedback form (interaction standard KB-3).
 */
export const INSIGHTS_KEY = apple
  ? bind("i", { mod: true, shift: true })
  : bind("i", { alt: true });

/** The header's switch for the Insights pane, and its key. */
export function InsightsToggle({
  open,
  onOpen,
}: {
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  useActions([
    {
      id: "insights",
      label: open ? "Close insights" : "Open insights",
      group: "View",
      key: INSIGHTS_KEY,
      scope: "page",
      kind: "navigate",
      run: () => onOpen(!open),
    },
    {
      id: "insights-close",
      label: "Close insights",
      key: bind("Escape"),
      scope: "page",
      kind: "navigate",
      rank: ESCAPE_RANK.back,
      enabled: open,
      run: () => onOpen(false),
    },
  ]);
  return (
    <Button
      variant="ghost"
      touch
      aria-pressed={open}
      aria-keyshortcuts={INSIGHTS_KEY.aria}
      onClick={() => onOpen(!open)}
      className="aria-pressed:bg-accent"
    >
      Insights
    </Button>
  );
}

/**
 * The list beside its Insights pane: from 1280 px a column of its own at the list's right, as
 * Linear's details pane, about 420 px; narrower, a sheet from the bottom over the list, the whole width.
 */
export function InsightsBeside({ children, ...props }: ListProps & { children: ReactNode }) {
  const wide = useWide();
  const open = props.search.insights !== undefined;
  const [full, setFull] = useState(false);
  const pane = <ListInsights {...props} fullscreen={full && open} onFullscreen={setFull} />;
  const close = () => {
    const { insights: _closed, ...rest } = props.search;
    props.go(rest);
  };
  return (
    <div className="flex flex-col md:min-h-0 md:flex-1 xl:flex-row">
      <div
        className={cn(
          "flex min-w-0 flex-col md:min-h-0 md:flex-1",
          full && open && wide && "hidden",
        )}
      >
        {children}
      </div>
      {open && wide && (
        <aside
          aria-label="Insights"
          className={cn("flex min-h-0 flex-col", full ? "flex-1" : "w-105 shrink-0 border-l")}
        >
          {pane}
        </aside>
      )}
      {!wide && (
        // Its open state is the address, so Back closes it by the navigation that opened it.
        <SidePanel
          open={open}
          onOpenChange={(next) => !next && close()}
          side="bottom"
          history="address"
          title="Insights"
          titleHidden
          showCloseButton={false}
          aria-labelledby="insights-title"
          className={cn("gap-0", full ? "h-full" : "h-11/12")}
        >
          {open && pane}
        </SidePanel>
      )}
    </div>
  );
}
