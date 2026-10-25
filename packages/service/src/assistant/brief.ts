import { uuidv7 } from "@ofrecord/db/ids";
import { type BriefSection, briefDoc, readBrief, readSentence } from "@ofrecord/engine";
import type { ToolCall, ToolResult, ToolSpec } from "@ofrecord/ports";
import type { PageKind, ReferenceAttrs } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { rows, withSession } from "../session/index.ts";
import { call, requirementRowsOf, type TurnRun } from "./reads.ts";
import { asCited, type Json, list, type Source, str } from "./sources.ts";
import type { Task } from "./turn.ts";

/**
 * The case brief and an Outline's draft (ADR 0018, section 4; ADR 0016, section 7), as one task of
 * the assistant's turn: the Case read whole as the person (its open Requirements, Evidence, Policy
 * versions, Comments, history, context items, and its meetings' transcripts), the model asked for
 * cited lines under the sections, and the answer written as the person's Draft of `create-page`
 * through the gateway. Every line cites what it rests on by id, as a reference (slice A); a line
 * citing nothing the turn read is left out. Follow-ups the model proposes are the person's Drafts of
 * real operations, made with the turn marked `proposeOnly`, so none ever acts.
 */

export interface BriefPlan {
  projectId: string;
  caseId: string;
  /** "the case brief", or the Outline's name. */
  name: string;
  sections: readonly BriefSection[];
  page: { kind: PageKind; title: string; outline_id?: string; meeting_id?: string };
}

/** What the task made, read once the turn ends. */
export interface BriefMade {
  draftId: string | null;
  followUps: string[];
  dropped: number;
}

/** The kinds of follow-up the model may propose (glossary, Follow-up). */
const followUpKinds = [
  "ask_document",
  "set_fact",
  "return_with_asks",
  "add_requirement",
  "mention",
] as const;
type FollowUpKind = (typeof followUpKinds)[number];

const PROPOSE = "propose-follow-up";

/** The task's one tool: a follow-up, as plain fields the task turns into a registry call. */
const proposeTool: ToolSpec = {
  name: PROPOSE,
  description:
    "Proposes one follow-up as a Draft the person sends or discards: ask for a document on a requirement, set a fact, return a requirement with asks, add a discretionary requirement, or mention someone in a comment. Nothing happens until the person sends it.",
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: [...followUpKinds] },
      requirement: {
        type: "string",
        description: "The requirement it is on: its result id, its id, or its name.",
      },
      document: { type: "string", description: "ask_document: the document type to ask for." },
      attribute: { type: "string", description: "set_fact: the attribute's slug." },
      value: { description: "set_fact: the value." },
      person: { type: "string", description: "mention: the member's name." },
      text: { type: "string", description: "The words of the ask, the reason, or the comment." },
    },
    required: ["kind", "text"],
    additionalProperties: false,
  },
};

/** A note's blocks as text, and its headings: the person's own words, which steer the brief. */
function notesOf(content: unknown): { text: string; headings: string[] } {
  const lines: string[] = [];
  const headings: string[] = [];
  const walk = (node: Json) => {
    const own = list(node.content)
      .filter((c) => c.type === "text")
      .map((c) => str(c.text))
      .join("");
    if (node.type === "heading" && own.trim()) headings.push(own.trim());
    if (own.trim()) lines.push(node.type === "heading" ? `# ${own.trim()}` : own.trim());
    for (const child of list(node.content)) if (child.type !== "text") walk(child);
  };
  if (content && typeof content === "object") walk(content as Json);
  return { text: lines.join("\n"), headings };
}

/**
 * The person's own notes for the meetings the turn read (ADR 0018, section 4): read in their own
 * turn alone, never anyone else's, since the notes are theirs by row policy. Their headings become
 * sections of the brief, as Granola's typed headings steer its notes.
 */
async function readNotes(run: TurnRun): Promise<{ text: string; headings: string[] }> {
  const all = { text: "", headings: [] as string[] };
  for (const m of run.meetings) {
    const got = await call(
      run,
      "get-personal-notes",
      { project_id: m.projectId, meeting_id: m.id },
      () => `Read your notes for ${m.title}`,
      () => [m.id],
    );
    const notes = notesOf(got?.content);
    if (!notes.text) continue;
    all.text += `Your notes for ${m.title}:\n${notes.text}\n`;
    all.headings.push(...notes.headings);
  }
  return all;
}

/** The sections asked for, then each of the person's headings not among them. */
const withHeadings = (
  sections: readonly BriefSection[],
  headings: string[],
): readonly BriefSection[] => {
  const known = new Set(sections.map((s) => s.heading.toLowerCase()));
  const added = [...new Set(headings)]
    .filter((h) => !known.has(h.toLowerCase()))
    .map((heading) => ({
      heading,
      instruction: "What the person noted under this heading, with what the case shows about it.",
    }));
  return [...sections, ...added];
};

/** What the model is asked, beside the person's words: the sections, the format, the follow-ups. */
function prompt(plan: BriefPlan, number: number | undefined, text: string): string {
  const sections = plan.sections
    .map((s) => `## ${s.heading}\nWhat goes here: ${s.instruction}`)
    .join("\n");
  return [
    `Draft ${plan.name} for case ${number ?? ""} from the results you were given.`,
    'Write it under exactly these headings, each on a line of its own starting with "## ", in this order:',
    sections,
    'Under each heading write one line per point, each starting with "- ", in plain language. Every line must cite the results it rests on; a line that cites nothing is left out. Under a heading with nothing to cite, write nothing: the page says Nothing recorded by itself.',
    "When a result states a date in words, write the day you take it to mean as {{date YYYY-MM-DD | the words exactly as the result says them}}, so the reader can check it.",
    `Then propose the follow-ups the case needs, each with the ${PROPOSE} tool. Nothing you propose happens until the person sends it. Propose none when none is needed.`,
    text,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The requirement a follow-up names, from the Case's evaluation: by result id, id, or name. */
function requirementNamed(requirements: Json[], named: string): Json | undefined {
  const id = /^requirement:[^/]+\/([^@]+)/.exec(named)?.[1] ?? named;
  const lower = named.trim().toLowerCase();
  return requirements.find((r) => r.id === id || str(r.name).toLowerCase() === lower);
}

/**
 * The Members a mention names, by name exactly but for case, as the person may read them: two
 * when two share the name, which the mention then refuses rather than pick one (quality F-5).
 */
const membersNamed = (run: TurnRun, name: string) =>
  withSession(run.deps.db, run.caller.session, (tx) =>
    rows<{ id: string; display_name: string }>(
      tx,
      sql`SELECT id, display_name FROM actors
           WHERE kind = 'member' AND lower(display_name) = lower(${name.trim()}) LIMIT 2`,
    ),
  );

type Planned = { operation: string; input: Json } | { refused: string };

/** The Case as the follow-ups need it: its version and its Requirements' outcomes and documents. */
type CaseNow = { version: number; requirements: Json[] } | { refused: string };

/**
 * Reads the Case for the follow-ups once per brief, through the registry as the person and in the
 * work log; follow-ups are only ever Drafts, so the Case does not move while the turn proposes
 * them, and a Draft on a Case that moved since shows as stale (quality F-6).
 */
async function readCaseNow(run: TurnRun, plan: BriefPlan): Promise<CaseNow> {
  const body = await call(
    run,
    "get-case",
    { project_id: plan.projectId, case_id: plan.caseId },
    (b) =>
      `${readSentence({ kind: "case", caseNumber: Number((b.case as Json | undefined)?.number) })} for its follow-ups`,
    () => [plan.caseId],
  );
  if (!body) return { refused: run.work.at(-1)?.sentence ?? "The case could not be read." };
  return {
    version: Number((body.case as Json | undefined)?.version),
    requirements: list((body.evaluation as Json | undefined)?.requirements),
  };
}

/** A return of the requirement with the asks given, through the Outcome that returns. */
function returnWith(at: Json, requirement: Json | undefined, asks: Json[], text: string): Planned {
  const outcome = list(requirement?.outcomes).find((o) => o.effect === "returns");
  if (!requirement || !outcome) return { refused: "That requirement cannot be returned." };
  return {
    operation: "decide",
    input: { ...at, requirement_id: requirement.id, outcome: outcome.name, rationale: text, asks },
  };
}

/** The registry call a follow-up is, or why it cannot be one. */
async function planFollowUp(
  run: TurnRun,
  plan: BriefPlan,
  input: Json,
  caseNow: () => Promise<CaseNow>,
): Promise<Planned> {
  const kind = str(input.kind) as FollowUpKind;
  const text = str(input.text).trim().slice(0, 2000);
  if (!followUpKinds.includes(kind) || !text) return { refused: "Name a kind and its words." };
  const now = await caseNow();
  if ("refused" in now) return now;
  const at = { project_id: plan.projectId, case_id: plan.caseId, expected_version: now.version };
  const requirement = requirementNamed(now.requirements, str(input.requirement));
  if (kind === "set_fact")
    return {
      operation: "set-fact",
      input: { ...at, attribute: input.attribute, value: input.value },
    };
  if (kind === "add_requirement")
    return {
      operation: "add-requirement",
      input: { ...at, requirement_id: requirement?.id ?? str(input.requirement), reason: text },
    };
  if (kind === "mention") {
    const [member, another] = await membersNamed(run, str(input.person));
    if (!member) return { refused: `No member is named ${str(input.person)}.` };
    if (another)
      return {
        refused: `Two members are named ${member.display_name}. Name them in the comment yourself.`,
      };
    return {
      operation: "create-comment",
      input: {
        id: uuidv7(),
        case_id: plan.caseId,
        body: `@[${member.display_name}](actor:${member.id}) ${text}`,
      },
    };
  }
  if (kind === "return_with_asks")
    return returnWith(at, requirement, [{ about: { other: true }, origin: "named", text }], text);
  const accepts = list((requirement?.evidence as Json | undefined)?.accepts);
  const wanted = str(input.document).toLowerCase();
  const doc = accepts.find((a) => a.slug === wanted || str(a.name).toLowerCase() === wanted);
  const ask = doc
    ? { about: { document: doc.slug }, origin: "named" }
    : { about: { other: true }, origin: "named", text };
  return returnWith(at, requirement, [ask], text);
}

/**
 * The reference a line cites for one source the turn read, by id (slice A's `ReferenceAttrs`); a
 * Requirement by its row, as every reference names one. Null for one the record cannot name.
 */
const referenceOf =
  (run: TurnRun, requirementRow: Map<string, string>) =>
  (key: string): ReferenceAttrs | null => {
    const s: Source | undefined = run.sources.get(key);
    if (!s) return null;
    const cited = asCited(s);
    const targetId = s.kind === "requirement" ? requirementRow.get(s.id) : s.id;
    if (!targetId) return null;
    return {
      id: uuidv7(),
      target_kind: cited.target_kind,
      target_id: targetId,
      target_version: cited.target_version,
      target_block_id: null,
      target_start: null,
      target_end: null,
      quote: null,
      label: s.label,
    };
  };

/** The case brief, or an Outline's draft, as a task of the assistant's turn. */
export function briefTask(given: BriefPlan): Task & { made: BriefMade } {
  const made: BriefMade = { draftId: null, followUps: [], dropped: 0 };
  let plan = given;
  let caseRead: Promise<CaseNow> | null = null;
  return {
    made,
    tools: [proposeTool],
    without: ["search-connected-sources"],
    async ask(run, text) {
      const notes = await readNotes(run);
      plan = { ...plan, sections: withHeadings(plan.sections, notes.headings) };
      const steer = notes.text
        ? `The person's own notes, private to them and read only for their brief. Use them to decide what matters; cite the case's results, never the notes:\n${notes.text}`
        : "";
      return {
        text: prompt(plan, run.ledger.cases[0]?.number, [steer, text].filter(Boolean).join("\n\n")),
        read: [],
      };
    },
    async runTool(run: TurnRun, tc: ToolCall): Promise<ToolResult> {
      const planned = await planFollowUp(run, plan, tc.input, () => {
        caseRead ??= readCaseNow(run, plan);
        return caseRead;
      });
      const answer = (summary: string, isError = false): ToolResult => ({
        callId: tc.id,
        summary,
        sources: [],
        ...(isError ? { isError } : {}),
      });
      if ("refused" in planned) return answer(planned.refused, true);
      run.caller.turn.proposeOnly = true;
      try {
        const before = run.drafts.length;
        const body = await call(run, planned.operation, planned.input, () => "Proposed");
        const draft = run.drafts[before];
        if (!body || !draft) return answer(run.work.at(-1)?.sentence ?? "Not proposed.", true);
        made.followUps.push(draft.id);
        return answer(`Proposed for the person to send or discard: ${draft.confirmation}`);
      } finally {
        run.caller.turn.proposeOnly = false;
      }
    },
    async finish(run, answer, citations) {
      const read = readBrief(answer, citations, plan.sections, (id) => run.sources.get(id)?.text);
      made.dropped = read.dropped;
      const requirementRow = await withSession(run.deps.db, run.caller.session, (tx) =>
        requirementRowsOf(tx, [plan.caseId]),
      );
      const content = briefDoc(read.sections, referenceOf(run, requirementRow));
      const before = run.drafts.length;
      await call(
        run,
        "create-page",
        { project_id: plan.projectId, case_id: plan.caseId, id: uuidv7(), ...plan.page, content },
        () => "Started the page as you",
      );
      made.draftId = run.drafts[before]?.id ?? null;
    },
  };
}
