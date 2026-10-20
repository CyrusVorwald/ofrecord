import type { PageDoc, ReferenceAttrs } from "@ofrecord/schemas";
import { canonical, formatDate } from "./text.ts";

/**
 * The case brief's pure rules (ADR 0018, section 4; ADR 0016, section 7): the sections it asks for,
 * the model's answer read into cited lines, and the page that holds them. Pure. A line stands only
 * on the sources the turn read and the answer's citation spans name, never on its own text; a date
 * the model resolved stays only beside the phrase a cited source says it in, as Granola keeps the
 * spoken words, so the reader can check it. An Outline's sections go through the same rules.
 */

export interface BriefSection {
  heading: string;
  instruction: string;
}

/** The case brief's own outline: what each open Requirement needs, what conflicts, what was said. */
export const caseBriefSections: readonly BriefSection[] = [
  {
    heading: "What each open requirement needs",
    instruction:
      "For each open requirement: what it needs to be met, and what is still missing. Cite the requirement and what shows each need.",
  },
  {
    heading: "What conflicts",
    instruction:
      "Where two sources disagree with each other or with the case's facts: an amount, a date, a name. Cite both sides.",
  },
  {
    heading: "What was said or decided",
    instruction:
      "What people said, asked for, or decided, and where: in a meeting, a mail, a chat, a comment, or a decision. Cite where it was said.",
  },
];

/** What a section with nothing to draw on reads, never a filler sentence (ADR 0016, section 7). */
export const NOTHING_RECORDED = "Nothing recorded.";

/** A day the model resolved, and the phrase a cited source says it in. */
export interface BriefDate {
  on: string;
  phrase: string;
}

export interface BriefLine {
  text: string;
  /** The ids of the sources it rests on, as the turn named them. */
  sources: string[];
  dates: BriefDate[];
}

export interface BriefRead {
  sections: { heading: string; lines: BriefLine[] }[];
  /** Lines dropped: uncited, or under a heading not asked for. */
  dropped: number;
}

interface Span {
  start: number;
  end: number;
  sourceIds: string[];
}

const squeeze = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const DATE = /\{\{date\s+(\d{4}-\d{2}-\d{2})\s*\|\s*([^}]+?)\s*\}\}/g;

/** A real day, `YYYY-MM-DD`. */
function dayOf(iso: string): Date | null {
  const at = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== iso ? null : at;
}

/** A line's dates: resolved beside the phrase when a cited source says it, else the phrase alone. */
function withDates(raw: string, said: string[]): { text: string; dates: BriefDate[] } {
  const dates: BriefDate[] = [];
  const text = raw.replace(DATE, (_all, iso: string, phrase: string) => {
    const day = dayOf(iso);
    if (!day || !said.some((s) => squeeze(s).includes(squeeze(phrase)))) return phrase;
    dates.push({ on: iso, phrase });
    return `${formatDate(day)} ("${phrase}")`;
  });
  return { text, dates };
}

/** Each line of the text with where it starts. */
function linesOf(text: string): { line: string; start: number }[] {
  let start = 0;
  return text.split("\n").map((line) => {
    const at = start;
    start += line.length + 1;
    return { line, start: at };
  });
}

/** The ids the citation spans name within a line, in order, each once. */
const sourcesWithin = (spans: readonly Span[], start: number, end: number): string[] => [
  ...new Set(spans.filter((c) => c.start < end && c.end > start).flatMap((c) => c.sourceIds)),
];

/**
 * The model's answer, read into the sections asked for: `## heading` starts one (matched by its
 * words, whatever their case), each other line with words is a line of it, its sources those the
 * citation spans over it name. An uncited line, and every line under a heading not asked for, is
 * dropped and counted.
 */
export function readBrief(
  text: string,
  citations: readonly Span[],
  sections: readonly BriefSection[],
  sourceText: (id: string) => string | undefined,
): BriefRead {
  const out = sections.map((s) => ({ heading: s.heading, lines: [] as BriefLine[] }));
  let current: (typeof out)[number] | null = null;
  let dropped = 0;
  for (const { line, start } of linesOf(text)) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line.trim());
    if (heading) {
      current = out.find((s) => squeeze(s.heading) === squeeze(heading[1] ?? "")) ?? null;
      continue;
    }
    const body = line.trim().replace(/^[-*•]\s+/, "");
    if (!body) continue;
    const sources = sourcesWithin(citations, start, start + line.length);
    if (!current || sources.length === 0) {
      dropped += 1;
      continue;
    }
    const said = sources.flatMap((id) => sourceText(id) ?? []);
    current.lines.push({ ...withDates(body, said), sources });
  }
  return { sections: out, dropped };
}

type Inline = NonNullable<Extract<PageDoc["content"][number], { type: "paragraph" }>["content"]>;

/** A line as page text: its words, then each source it cites as a reference. */
function lineInlines(line: BriefLine, cite: (id: string) => ReferenceAttrs | null): Inline {
  const refs = line.sources.flatMap((id) => {
    const attrs = cite(id);
    return attrs ? [attrs] : [];
  });
  if (refs.length === 0) return [];
  return [
    { type: "text", text: line.text },
    ...refs.flatMap((attrs) => [
      { type: "text" as const, text: " " },
      { type: "reference" as const, attrs },
    ]),
  ];
}

/**
 * The page a brief or an Outline's draft is: a heading per section, its lines as a list, each line
 * citing what it rests on as references (slice A's `ReferenceAttrs`, by id), and "Nothing recorded."
 * under a section with no line left. A line none of whose sources can be cited is dropped.
 */
export function briefDoc(
  sections: BriefRead["sections"],
  cite: (sourceId: string) => ReferenceAttrs | null,
): PageDoc {
  const content: PageDoc["content"] = [];
  for (const s of sections) {
    content.push({
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: s.heading }],
    });
    const items = s.lines.map((l) => lineInlines(l, cite)).filter((inl) => inl.length > 0);
    if (items.length === 0) {
      content.push({
        type: "paragraph",
        attrs: {},
        content: [{ type: "text", text: NOTHING_RECORDED }],
      });
      continue;
    }
    content.push({
      type: "bulletList",
      attrs: {},
      content: items.map((inl) => ({
        type: "listItem",
        attrs: {},
        content: [{ type: "paragraph", attrs: {}, content: inl }],
      })),
    });
  }
  return { type: "doc", content };
}

/**
 * What a brief was made from, as one canonical string the service hashes: the Case's version and
 * each item read with its own version or hash. Order does not matter; any change does, so a brief
 * is stale once anything it read has changed.
 */
export const basisKey = (basis: { case_version: number; items: readonly string[] }): string =>
  canonical({ case_version: basis.case_version, items: [...basis.items].sort() });
