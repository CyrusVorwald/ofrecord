import type { HistoryCommand, HistoryEntryPublic } from "@ofrecord/schemas";
import { threads } from "@ofrecord/schemas/comment-text";
import { type RunOf, runsOf } from "./history-groups";
import type { Comment } from "./tables";

/**
 * The History feed's one story (docs/client-architecture.md, Comments): entries and comment threads
 * by the server's instants, an entry first on a tie. A thread later than the last entry read waits
 * for the history's end unless it is `revealed`, as a linked comment is.
 */
export type TimelineItem =
  | { kind: "entry"; entry: HistoryEntryPublic }
  | { kind: "comment"; comment: Comment; replies: Comment[] }
  | { kind: "resolution"; resolution: ThreadResolution };

/** A thread resolved or reopened, in its place in time (wave 7, final review CMP-6). */
export interface ThreadResolution {
  id: string;
  comment_id: string;
  resolved: boolean;
  actor_id: string;
  created_at: string;
}

export function timeline(
  entries: readonly HistoryEntryPublic[],
  comments: readonly Comment[],
  historyDone: boolean,
  revealed?: string,
  resolutions: readonly ThreadResolution[] = [],
): TimelineItem[] {
  const at = (instant: string) => Date.parse(instant);
  const last = entries.at(-1);
  const read = (instant: string) =>
    historyDone || (last !== undefined && at(instant) <= at(last.occurred_at));
  const shown: (TimelineItem & { at: number })[] = [
    ...threads(comments)
      .filter(({ comment: c }) => c.id === revealed || read(c.created_at))
      .map((t) => ({ kind: "comment" as const, ...t, at: at(t.comment.created_at) })),
    // A resolve or reopen of a thread the feed holds, as the thread's own line says who did it.
    ...resolutions
      .filter((r) => read(r.created_at) && comments.some((c) => c.id === r.comment_id))
      .map((resolution) => ({
        kind: "resolution" as const,
        resolution,
        at: at(resolution.created_at),
      })),
  ].sort((a, b) => a.at - b.at);
  const items: TimelineItem[] = [];
  let next = 0;
  const before = (instant: number) => {
    for (; next < shown.length; next++) {
      const { at: when, ...item } = shown[next] as (typeof shown)[number];
      if (when >= instant) return;
      items.push(item as TimelineItem);
    }
  };
  for (const entry of entries) {
    before(at(entry.occurred_at));
    items.push({ kind: "entry", entry });
  }
  before(Number.POSITIVE_INFINITY);
  return items;
}

/** How near in time one person's entries must be to read as one run. */
const RUN_MS = 5 * 60_000;

/** The most entries one run folds, so a long afternoon of small acts still reads in parts. */
const RUN_MOST = 10;

/** A run of one person's entries, which the feed shows as its first with the rest folded under it. */
export type FeedItem = TimelineItem | { kind: "run"; entries: HistoryEntryPublic[] };

/**
 * The feed with each run of consecutive minor entries one person made through one channel, for the
 * same person, within five minutes of each other, folded into one item of at most ten, as Linear's
 * activity coalesces one person's changes (`runsOf`, shared with record history). Only minor acts
 * fold (`minor`); a decision, a waiver, a reassignment, a close, anything with a reason, and every
 * re-check by the System stand on their own, so no act of weight is hidden under "more". A comment
 * between two entries ends the run.
 */
export function folded(items: readonly TimelineItem[]): FeedItem[] {
  const out: FeedItem[] = [];
  let pending: HistoryEntryPublic[] = [];
  const flush = () => {
    for (const run of runsOf(pending, entryRun, RUN_MS, RUN_MOST))
      out.push(
        run.length > 1
          ? { kind: "run", entries: run }
          : { kind: "entry", entry: run[0] as HistoryEntryPublic },
      );
    pending = [];
  };
  for (const item of items) {
    if (item.kind === "entry") pending.push(item.entry);
    else {
      flush();
      out.push(item);
    }
  }
  flush();
  return out;
}

/** The commands whose entries may fold: a file added, a value set. */
const minorCommands: ReadonlySet<HistoryCommand> = new Set(["add_evidence", "set_fact"]);

/** Requirement statuses an entry must never hide by moving a requirement into them. */
const weighty: ReadonlySet<string> = new Set(["waived", "withdrawn", "needs_reconfirmation"]);

/**
 * Whether an entry is a minor act, which may fold into its author's run: a file added or a value
 * set, by a person, with no decision, reason, enforcement, or Check gone past, that moved no
 * requirement to waived, withdrawn, or needing to be confirmed again.
 */
function minor(e: HistoryEntryPublic): boolean {
  const moved = Object.entries(e.requirement_statuses_after).some(
    ([id, status]) => weighty.has(status) && e.requirement_statuses_before[id] !== status,
  );
  return (
    minorCommands.has(e.command) &&
    e.channel !== "system" &&
    e.decision_id === null &&
    e.reason === null &&
    e.enforcement === null &&
    !e.check_overrides?.length &&
    !moved
  );
}

const entryRun: RunOf<HistoryEntryPublic> = {
  actor: (e) => e.actor_id,
  channel: (e) => e.channel,
  scope: (e) => e.on_behalf_of_actor_id ?? null,
  at: (e) => e.occurred_at,
  joins: minor,
};
