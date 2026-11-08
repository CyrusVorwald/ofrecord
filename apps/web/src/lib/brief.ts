import type { BlockNode, InlineNode, PageDoc, ReferenceAttrs } from "@ofrecord/schemas";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { apiFetch, type Output, streams } from "./api";
import { useTurnStream } from "./assistant";
import { formatDate, formatDateTime, formatTime, readerZone, zoneName } from "./format";
import { keys } from "./keys";

/**
 * The case brief (ADR 0018, section 4; docs/client/case-page.md, The case brief): the reader's
 * own Draft of a page the assistant made from the case's context, read from the server, never
 * shown before the server answers.
 */
export type Brief = NonNullable<Output<"get-case-brief">["brief"]>;

/** The reader's brief being drafted now: asked for, with its turn to follow, or the job's. */
export type BriefDrafting = Output<"get-case-brief">["drafting"];
/** A brief asked for, in this tab or another, with the turn to follow and when it started. */
type AskedDraft = Extract<NonNullable<BriefDrafting>, { trigger: "person" }>;

interface OnCase {
  project_id: string;
  case_id: string;
  outline_id?: string;
  meeting_id?: string;
}

export const briefOptions = (at: OnCase) =>
  queryOptions({
    queryKey: keys.brief(at.case_id, at.outline_id ?? null, at.meeting_id ?? null),
    // A person's brief being drafted is named with its turn and followed (`useFollowAsked`); the
    // job's is read again on the `brief.changed` it ends with, so the tab shows the brief once it
    // is there, with no poll (quality web-5b, A-5).
    queryFn: ({ signal }) => apiFetch("get-case-brief", at, { signal }),
  });

/** One line of a brief as it reads: its words, and what it rests on, each a reference by id. */
export interface BriefLine {
  key: string;
  text: string;
  refs: ReferenceAttrs[];
}

export interface BriefSection {
  heading: string;
  /** Empty when the section reads "Nothing recorded". */
  lines: BriefLine[];
}

const inlineText = (nodes: InlineNode[] | undefined) =>
  (nodes ?? [])
    .flatMap((n) => (n.type === "text" ? [n.text] : []))
    .join("")
    .trim();

const refsOf = (nodes: InlineNode[] | undefined): ReferenceAttrs[] =>
  (nodes ?? []).flatMap((n) => (n.type === "reference" ? [n.attrs] : []));

/** The lines of a list block: each item's first paragraph. */
function listLines(block: BlockNode, at: number): BriefLine[] {
  if (block.type !== "bulletList" && block.type !== "orderedList") return [];
  return block.content.flatMap((item, i) => {
    const para = item.content.find((c) => c.type === "paragraph");
    if (para?.type !== "paragraph") return [];
    return [
      {
        key: item.attrs.id ?? `${at}-${i}`,
        text: inlineText(para.content),
        refs: refsOf(para.content),
      },
    ];
  });
}

/**
 * The brief's page read back into its sections, as the engine wrote it: a heading, then its cited
 * lines, or the paragraph that says nothing was recorded. Pure.
 */
export function briefSections(doc: PageDoc): BriefSection[] {
  const out: BriefSection[] = [];
  doc.content.forEach((block, i) => {
    if (block.type === "heading") {
      out.push({ heading: inlineText(block.content), lines: [] });
      return;
    }
    const current = out.at(-1);
    if (current) current.lines.push(...listLines(block, i));
  });
  return out;
}

/**
 * When a draft started, in the reader's zone: "at 14:02" today, else "on 19 October 2026 at 23:58
 * UTC", its day, time and zone named.
 */
function startedWhen(instant: string, now: Date): string {
  const time = formatTime(instant);
  if (formatDate(instant) === formatDate(now.toISOString())) return `at ${time}`;
  return `on ${formatDate(instant)} at ${time} ${zoneName(instant, readerZone())}`;
}

/** What the Brief tab's head is told: who drafts what, and a followed draft that stopped. */
interface BriefHead {
  /** This tab drafts it. */
  here: boolean;
  /** The brief being drafted, as the server or this tab's follow of it says. */
  drafting: BriefDrafting;
  /** A followed draft the server no longer follows, with when it started where that is known. */
  stopped: { startedAt: string | null } | null;
  /** What "today" is measured from; the clock when not given. */
  now?: Date;
}

/**
 * What the Brief tab's head says: this tab drafting, a followed draft that stopped, one asked for
 * elsewhere or the job's, none yet, stale, or when and why it was made.
 */
export function briefStatus(
  brief: Brief | null,
  { here, drafting, stopped, now = new Date() }: BriefHead,
): string {
  if (here) return "Drafting. The assistant is reading the case.";
  if (stopped)
    return stopped.startedAt
      ? `The draft started ${startedWhen(stopped.startedAt, now)} stopped before it finished.`
      : "The draft stopped before it finished.";
  if (drafting?.trigger === "person")
    return `Drafting at your request, started ${startedWhen(drafting.started_at, now)}. The assistant is reading the case.`;
  if (drafting?.trigger === "transcript")
    return "Being drafted for you after a meeting's transcript arrived. It shows here once it is done.";
  if (!brief)
    return "The assistant reads this case's steps, evidence, comments, and everything connected to it, and drafts what each step needs, what conflicts, and what was said. Only you see it until you save it.";
  if (brief.stale) return "Something it read has changed since this brief.";
  const why = brief.trigger === "transcript" ? " when a meeting's transcript arrived" : "";
  return `Drafted by the assistant for you${why}, ${formatDateTime(brief.made_at)}. Only you can see it.`;
}

/**
 * Drafts the brief as a followed turn of the assistant (B's resumable stream): the text as it is
 * written, then the stored brief, read again from the server; a dropped connection comes back to it.
 * `follow` follows a brief the server says is being drafted at the reader's request, asked in
 * another tab or lost with this tab's stream, never one this tab started or already followed, as
 * the conversation follows an answer worked elsewhere. `elsewhere` names the followed one, which
 * this tab did not start, and `here` says this tab drafts its own. `stopped` says a draft this tab
 * followed, its own or picked up from the server, that the server no longer follows, as after a
 * restart, with its start when it was picked up from the server. `drafting` reads the server's
 * answer without the draft Stop ended here, which the server names until the stopped turn has
 * ended its row.
 */
export function useBriefStream(at: OnCase) {
  const queryClient = useQueryClient();
  const turn = useTurnStream(
    "brief.turn",
    `${at.case_id}:${at.outline_id ?? ""}:${at.meeting_id ?? ""}`,
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.briefs(at.case_id) }),
        queryClient.invalidateQueries({ queryKey: keys.everyDraft() }),
      ]),
  );
  // The draft last picked up from the server, so its follow is told apart from this tab's own.
  const [picked, setPicked] = useState<AskedDraft | null>(null);
  // The turn Stop ended here: the server's read can still name it as drafting for a moment.
  const [stoppedId, setStoppedId] = useState<string | null>(null);
  const draft = () => {
    setPicked(null);
    setStoppedId(null);
    return turn.start(
      streams.brief(at.project_id, at.case_id),
      {
        ...(at.outline_id ? { outline_id: at.outline_id } : {}),
        ...(at.meeting_id ? { meeting_id: at.meeting_id } : {}),
      },
      "brief",
    );
  };
  const follow = (asked: AskedDraft) => {
    if (turn.followed(asked.follow_id)) return;
    setPicked(asked);
    setStoppedId(null);
    turn.followOnce(asked.follow_id, "brief");
  };
  const stop = () => {
    setStoppedId(turn.following?.turnId ?? null);
    turn.stop();
  };
  const drafting = (server: BriefDrafting): BriefDrafting =>
    server?.trigger === "person" && server.follow_id === stoppedId ? null : server;
  const elsewhere = picked && turn.following?.turnId === picked.follow_id ? picked : null;
  const stopped = turn.lost ? { startedAt: picked?.started_at ?? null } : null;
  return {
    draft,
    follow,
    following: turn.following,
    here: turn.following !== null && !elsewhere,
    elsewhere,
    stopped,
    drafting,
    error: turn.error,
    stop,
  };
}

/**
 * Follows the brief the server says is being drafted at the reader's request, asked in another tab
 * or lost with this tab's stream, one at a time and never while this tab follows one, as the
 * conversation follows an answer worked elsewhere (web-9b2). Once it ends, the read names the
 * next, if any.
 */
export function useFollowAsked(
  stream: Pick<ReturnType<typeof useBriefStream>, "follow" | "following">,
  drafting: BriefDrafting | undefined,
) {
  const asked = drafting?.trigger === "person" ? drafting : null;
  const target = stream.following ? null : (asked?.follow_id ?? null);
  const followAsked = useEffectEvent(() => {
    if (asked) stream.follow(asked);
  });
  useEffect(() => {
    if (target) followAsked();
  }, [target]);
}

/** The brief's text as it is written, its date marks said as the words they stand on. Pure. */
export const writingText = (text: string): string =>
  text.replace(/\{\{date\s+[0-9-]+\s*\|\s*([^}]+?)\s*\}\}/g, "$1").replace(/^#+\s+/gm, "");
