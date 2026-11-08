import type { BlockNode, InlineNode, PageDoc, ReferenceAttrs } from "@ofrecord/schemas";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { apiFetch, type Output, streams } from "./api";
import { useTurnStream } from "./assistant";
import { formatDateTime } from "./format";
import { keys } from "./keys";

/**
 * The case brief (ADR 0018, section 4; docs/client/case-page.md, The case brief): the reader's
 * own Draft of a page the assistant made from the case's context, read from the server, never
 * shown before the server answers.
 */
export type Brief = NonNullable<Output<"get-case-brief">["brief"]>;

/** The reader's brief being drafted now: asked for, with the turn to follow, or the job's; or null. */
export type BriefDrafting = Output<"get-case-brief">["drafting"];

interface OnCase {
  project_id: string;
  case_id: string;
  outline_id?: string;
  meeting_id?: string;
}

export const briefOptions = (at: OnCase) =>
  queryOptions({
    queryKey: keys.brief(at.case_id, at.outline_id ?? null, at.meeting_id ?? null),
    // While the worker drafts it (after a transcript, or again after a worker stopped), the tab
    // says so; the `brief.changed` its job ends with reads it again, so the tab shows the brief
    // once it is there, with no poll (quality web-5b, A-5).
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

/** What the Brief tab's head says: drafting, none yet, stale, or when and why it was made. Pure. */
export function briefStatus(brief: Brief | null, drafting: boolean, queued = false): string {
  if (drafting) return "Drafting. The assistant is reading the case.";
  if (queued) return "Being drafted for you. It shows here once it is done.";
  if (!brief)
    return "The assistant reads this case's steps, evidence, comments, and everything connected to it, and drafts what each step needs, what conflicts, and what was said. Only you see it until you save it.";
  if (brief.stale) return "Something it read has changed since this brief.";
  const why = brief.trigger === "transcript" ? " when a meeting's transcript arrived" : "";
  return `Drafted by the assistant for you${why}, ${formatDateTime(brief.made_at)}. Only you can see it.`;
}

/**
 * Drafts the brief as a followed turn of the assistant (B's resumable stream): the text as it is
 * written, then the stored brief, read again from the server; a dropped connection comes back to it.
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
  const draft = () =>
    turn.start(
      streams.brief(at.project_id, at.case_id),
      {
        ...(at.outline_id ? { outline_id: at.outline_id } : {}),
        ...(at.meeting_id ? { meeting_id: at.meeting_id } : {}),
      },
      "brief",
    );
  return { draft, following: turn.following, error: turn.error, stop: turn.stop };
}

/** The brief's text as it is written, its date marks said as the words they stand on. Pure. */
export const writingText = (text: string): string =>
  text.replace(/\{\{date\s+[0-9-]+\s*\|\s*([^}]+?)\s*\}\}/g, "$1").replace(/^#+\s+/gm, "");
