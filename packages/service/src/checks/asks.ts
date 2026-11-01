import {
  askText,
  type CaseState,
  type CommandInput,
  decisionEvidenceIds,
  fileIdentity,
  requirementSpecOf,
  run,
} from "@ofrecord/engine";
import type {
  AskKind,
  Check,
  Decide,
  FormField,
  Issue,
  NewReturnAsk,
  ProcessDefinition,
  Refusal,
  Requirement,
  ReturnAskAbout,
  StoredReturnAsk,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { actorFor } from "../cases/actor.ts";
import type { LoadedCase } from "../cases/load-state.ts";
import { invalidFields } from "../errors.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import {
  type CaseRow,
  checksOfType,
  definitionChecks,
  documents,
  type Found,
  type Item,
  intakeOf,
  missing,
  ofEntry,
  type Planned,
  type PlannedScope,
  planOf,
  RETURN_REASON,
  type Read,
  type Returning,
  reasonOf,
  type Sources,
} from "./sources.ts";

/**
 * Return asks (docs/assisted-submission.md, Return asks): what a Return may ask for, the runs that
 * suggest asks from the reviewer's reason, the runs that check a resubmission against them, and
 * the asks a `decide` carries, numbered and worded under the Case lock. A question is picked by
 * what an ask is about; the reason, the label, an ask's own words, and new text travel as state.
 */

/** Asked of each candidate while the reviewer writes the reason. */
export const SUGGEST_QUESTIONS = {
  check: "Does the reviewer's reason say the submission fails the check named in the label?",
  document:
    "Does the reviewer's reason ask for the document named in the label to be added or replaced?",
  field: "Does the reviewer's reason ask for the field named in the label to be changed?",
} as const;

/** Asked of each ask's new text once the requester submits again; an ask about a Check asks none. */
export const RESUBMIT_QUESTIONS = {
  document: "Does the new document text answer the reviewer's reason?",
  field: "Does the new value answer the reviewer's reason?",
  other: "Does what changed answer what the reviewer asked?",
} as const;

/** The labels of an ask's state parts besides the reason's. */
const CANDIDATE = "What may be asked for";
const ASKED = "What the reviewer asked";

/** What an ask is about, as one word; a member added to ReturnAskAbout fails to compile here. */
export function kindOf(about: ReturnAskAbout): AskKind {
  if ("check" in about) return "check";
  if ("document" in about) return "document";
  if ("field" in about) return "field";
  if ("other" in about) return "other";
  return about satisfies never;
}

/** What an ask is about, as its run's check id names it: "document:quote:Signed", "other:2". */
export const keyOf = (about: ReturnAskAbout, askId = ""): string =>
  [
    kindOf(about),
    ...("check" in about
      ? [about.check]
      : "field" in about
        ? [about.field]
        : "document" in about
          ? [about.document, ...(about.role ? [about.role] : [])]
          : [askId]),
  ].join(":");

/** Something a Return may ask for: what, its label, and its sentence. */
export interface Candidate {
  about: Exclude<ReturnAskAbout, { other: true }>;
  label: string;
  key: string;
  text: string;
}

/** The Requirements a decision would reopen, by the engine, or why it refuses the decision. */
export function reopenedBy(
  ctx: OperationContext,
  loaded: LoadedCase,
  input: Extract<CommandInput, { command: "decide" }>,
): string[] | Refusal {
  const result = run(loaded.state, input, actorFor(ctx, loaded.projectId), ctx.now);
  if (!result.ok) return result.refusal;
  return result.state.changes.flatMap((c) =>
    c.kind === "returned" && c.decisionId === input.decisionId ? [c.requirementId] : [],
  );
}

/** The Checks in scope of a submit of a Requirement: its own, then each type's it asks for. */
const checksOf = (d: ProcessDefinition, spec: Requirement | null | undefined): Check[] => [
  ...(spec?.checks ?? []),
  ...(spec?.requires?.documents ?? []).flatMap((e) => checksOfType(d, e.type)),
];

/** A file bound toward a Requirement, as an ask reads it. */
interface Bound {
  type: string;
  role?: string | null | undefined;
  sequence: number;
  /**
   * When its bytes were first bound toward the Requirement (`fileIdentity`, the engine's): the same
   * file sent back and added again is no new file, as the engine's evidence reads it.
   */
  firstSequence?: number;
  at: Date;
}

/** The current files bound toward `requirementIds`, each with when its bytes were first bound. */
export const filesOf = (state: CaseState, requirementIds: string[]): Bound[] => {
  const current = new Set(decisionEvidenceIds(state));
  const toward = state.evidence.filter(
    (e) => e.kind === "document" && requirementIds.includes(e.requirementId ?? ""),
  );
  const first = new Map<string, number>();
  for (const e of toward)
    first.set(fileIdentity(e), Math.min(first.get(fileIdentity(e)) ?? e.sequence, e.sequence));
  return toward.flatMap((e) =>
    current.has(e.id)
      ? [
          {
            type: e.documentTypeSlug ?? "",
            role: e.role,
            sequence: e.sequence,
            firstSequence: first.get(fileIdentity(e)) ?? e.sequence,
            at: e.at,
          },
        ]
      : [],
  );
};

/** The intake Form's fields that set an Attribute, the only ones a Case can change. */
export const intakeFields = async (tx: Tx, loaded: LoadedCase): Promise<FormField[]> =>
  (await intakeOf(tx, loaded.row.intake_form_response_id)).schema.fields.filter((f) => f.attribute);

/** What labels a document an ask names: its role, else its type's name. */
export const documentLabel = (
  type: string,
  role: string | undefined,
  names: Record<string, string>,
) => role ?? names[type] ?? type;

/** Whether a value holds something: not absent, blank, or an empty list. */
const held = (value: unknown) =>
  value !== undefined &&
  value !== null &&
  !(typeof value === "string" && value.trim() === "") &&
  !(Array.isArray(value) && value.length === 0);

/**
 * What a Return reopening `reopened` may ask for, a closed list: the Checks in scope of a submit of
 * each; the document entries they ask for, "Replace" when a current file of one is added toward
 * them; and the intake Form's fields that set an Attribute, each the requester's to fill (a field
 * only a reviewer sets is not on the intake Form), "Fill in" one left empty; each once.
 */
export async function candidates(
  tx: Tx,
  loaded: LoadedCase,
  reopened: string[],
): Promise<Candidate[]> {
  const { state } = loaded;
  if (reopened.length === 0) return [];
  const specs = reopened.map(requirementSpecOf(state));
  const bound = filesOf(state, reopened);
  const out = [
    ...specs
      .flatMap((s) => checksOf(state.definition, s))
      .map((c) => ({
        about: { check: c.id },
        label: c.name,
        text: askText({ check: c.name, advice: c.advice }),
      })),
    ...specs
      .flatMap((s) => s?.requires?.documents ?? [])
      .map((e) => {
        const label = documentLabel(e.type, e.role, state.names.documentTypes);
        const about = { document: e.type, ...(e.role ? { role: e.role } : {}) };
        return {
          about,
          label,
          text: askText({ document: label, bound: bound.some(ofEntry(about)) }),
        };
      }),
    ...(await intakeFields(tx, loaded)).map((f) => ({
      about: { field: f.slug },
      label: f.label,
      text: askText({ field: f.label, filled: held(loaded.values[f.attribute ?? ""]) }),
    })),
  ].map((c) => ({ ...c, key: keyOf(c.about) }));
  return out.filter((c, i) => out.findIndex((d) => d.key === c.key) === i);
}

/** An ask's run: a yes or no question, the Check named by its id, never by a person's words. */
const yesNo = (id: string, name: string, question: string, setting: Check["setting"]): Check => ({
  id,
  name,
  question,
  answer: { type: "yes_no" },
  reads: [{ returnReason: true }],
  setting,
});

/**
 * One run per candidate, while the reviewer writes: the reason as drafted, stored by hash alone as
 * a draft is, then the candidate's label. It joins the Case and names no Requirement, Decision, or ask.
 */
export function planSuggestions(loaded: LoadedCase, list: Candidate[], reason: string): Planned[] {
  const { row, projectId, definition } = loaded;
  const setting = definition.returnAsks?.setting ?? "advise";
  const drafted: Found = {
    source: "return_reason",
    label: RETURN_REASON,
    ref: {},
    texts: [reason],
  };
  const at = {
    projectId,
    processId: row.process_id,
    processVersionId: row.process_version_id,
    caseId: row.id,
    attachedTo: "return_ask" as const,
    moment: "return" as const,
    caseRequirementId: null,
    requirementId: null,
    ask: { decisionId: null, askId: null },
  };
  return list.map((c) =>
    planOf(
      yesNo(
        `suggest:${c.key}`,
        c.label,
        SUGGEST_QUESTIONS[kindOf(c.about) as keyof typeof SUGGEST_QUESTIONS],
        setting,
      ),
      at,
      [
        [{ returnReason: true }, drafted],
        [{ ask: c.about }, { source: "label", label: CANDIDATE, ref: {}, texts: [c.label] }],
      ],
      null,
    ),
  );
}

/** Whether an ask of a Return belongs to a Requirement it reopened, by its `spec`. */
export function belongs(
  d: ProcessDefinition,
  spec: Requirement | null | undefined,
  { about }: StoredReturnAsk,
): boolean {
  if ("check" in about) return checksOf(d, spec).some((c) => c.id === about.check);
  if ("document" in about)
    return (spec?.requires?.documents ?? []).some(
      (e) => e.type === about.document && e.role === about.role,
    );
  return true;
}

/**
 * The facts an ask in the reviewer's own words may read: those a Check of the Process or a field
 * of the intake Form names, and no other (Privacy).
 */
export const namedFacts = (d: ProcessDefinition, fields: FormField[]): string[] => [
  ...fields.flatMap((f) => (f.attribute ? [f.attribute] : [])),
  ...definitionChecks(d)
    .flatMap((c) => [...c.reads, ...(c.answer.type === "value" ? [c.answer.compare.with] : [])])
    .flatMap((r) => ("fact" in r ? [r.fact] : [])),
];

/** What changed toward a Requirement after a Return: its files, and its named facts at their last change. */
export interface Changes<F extends Bound = Bound> {
  files: F[];
  facts: { attribute: string; at: Date }[];
}

/** Of the current `files`, those bound after the Return; the `named` facts set or cleared since, by `asOf`. */
export async function changesSince<F extends Bound>(
  tx: Tx,
  at: { row: { id: string; record_id: string }; ret: Returning; files: F[]; named: string[] },
  asOf: Date | null,
): Promise<Changes<F>> {
  const { row, ret } = at;
  return {
    // A file whose bytes were there at the Return answers nothing, as the engine reads it: the
    // same quote added again is not the new one asked for (clarity critique, requester).
    files: at.files.filter(
      (f) => f.sequence > ret.sequence && (f.firstSequence ?? f.sequence) > ret.sequence,
    ),
    facts: await rows<{ attribute: string; at: Date }>(
      tx,
      sql`SELECT a.slug AS attribute, max(t.at) AS at
            FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id,
                 LATERAL (VALUES (v.active_from), (v.active_until)) AS t(at)
           WHERE (v.record_id = ${row.record_id} OR v.case_id = ${row.id}) AND t.at > ${ret.occurred_at}
             AND a.slug = ANY(${textArray(at.named)})
             AND (${asOf}::timestamptz IS NULL OR t.at <= ${asOf}::timestamptz)
           GROUP BY a.slug ORDER BY a.slug`,
    ),
  };
}

/**
 * An ask's test in code: what changed toward it since the Return (a document ask's files of its
 * type and role, a field ask's Attribute, an `other` ask's every change), and when it last did,
 * null when nothing did.
 */
export function changedFor<F extends Bound>(
  about: ReturnAskAbout,
  { files, facts }: Changes<F>,
  fields: FormField[],
) {
  const attribute =
    "field" in about ? (fields.find((f) => f.slug === about.field)?.attribute ?? "") : "";
  const mine = {
    files: "field" in about ? [] : "document" in about ? files.filter(ofEntry(about)) : files,
    facts:
      "document" in about
        ? []
        : "field" in about
          ? facts.filter((f) => f.attribute === attribute)
          : facts,
  };
  const ats = [...mine.files, ...mine.facts].map((x) => new Date(x.at).getTime());
  return { ...mine, attribute, last: ats.length ? Math.max(...ats) : null };
}

/**
 * What a resubmission's run of `ask` reads: the reason, then the new files of its type and role,
 * or its field's value; for an ask in the reviewer's own words, their words, then every new file
 * and changed fact.
 */
function readsOf(
  ask: StoredReturnAsk,
  change: ReturnType<typeof changedFor<Item & Bound>>,
  ret: Returning,
  sources: Sources,
): Read[] {
  const { about } = ask;
  const fact = (slug: string): Read => [
    { fact: slug },
    sources.fact?.(slug) ?? missing("fact", slug),
  ];
  const text = (read: { document: string; role?: string | undefined }): Read => [
    read,
    documents(change.files, read, sources.types ?? {}),
  ];
  const reason: Read = [{ returnReason: true }, reasonOf(ret)];
  if ("document" in about) return [reason, text(about)];
  if ("field" in about) return [reason, fact(change.attribute)];
  const words: Found = {
    source: "return_reason",
    label: ASKED,
    ref: { decision_id: ret.id },
    texts: [ask.text],
  };
  return [
    [{ ask: about }, words],
    ...[...new Set(change.files.map((f) => f.type))].map((t) => text({ document: t })),
    ...[...new Set(change.facts.map((f) => f.attribute))].map(fact),
  ];
}

/**
 * The runs that check a resubmission against the Return's asks that belong to the Requirement, and
 * the Checks its Check asks name, which hold at the Return's setting (Return asks). A document or
 * field ask whose test in code fails is decided a concern with no call; an `other` ask with
 * nothing new to read runs nothing, since the reason alone is never asked about.
 */
export async function planAsks(
  tx: Tx,
  at: {
    c: CaseRow;
    spec: Requirement | null | undefined;
    scope: Omit<PlannedScope, "attachedTo">;
    sources: Sources;
    files: (Item & Bound)[];
  },
  ret: Returning,
): Promise<{ planned: Planned[]; checks: Set<string>; setting: "advise" | "require" }> {
  const { c, scope, sources } = at;
  const setting = c.definition.returnAsks?.setting ?? "advise";
  const mine = ret.asks.filter((a) => belongs(c.definition, at.spec, a));
  const fields = sources.intake ?? [];
  const named = namedFacts(c.definition, fields);
  const changes = await changesSince(tx, { row: c, ret, files: at.files, named }, null);
  const planned = mine.flatMap((ask): Planned[] => {
    const { about } = ask;
    const change = changedFor(about, changes, fields);
    if ("check" in about || ("other" in about && change.last === null)) return [];
    const decided = change.last === null ? ("concern" as const) : null;
    const id = `ask:${keyOf(about, ask.id)}`;
    const question = RESUBMIT_QUESTIONS[kindOf(about) as keyof typeof RESUBMIT_QUESTIONS];
    const one = planOf(
      yesNo(id, id, question, setting),
      { ...scope, attachedTo: "return_ask", ask: { decisionId: ret.id, askId: ask.id } },
      readsOf(ask, change, ret, sources),
      null,
      [ret.id, ask.id, decided],
    );
    return [decided ? { ...one, decided } : one];
  });
  const checks = new Set(mine.flatMap((a) => ("check" in a.about ? [a.about.check] : [])));
  return { planned, checks, setting };
}

type DecideBody = z.output<typeof Decide>;

/**
 * Refuses at `path` a decision whose Outcome does not return, or a Process that names no asks on a
 * Return, either of which can carry none.
 */
export function refuseUnasked(
  loaded: LoadedCase,
  input: { requirementId: string; outcome: string },
  path: string[],
): void {
  const outcome = requirementSpecOf(loaded.state)(input.requirementId)?.outcomes.find(
    (o) => o.name === input.outcome,
  );
  if (outcome?.effect !== "returns")
    throw invalidFields([{ path, message: "Only a return carries asks." }]);
  if (!loaded.definition.returnAsks)
    throw invalidFields([{ path, message: "This process does not name asks on a return." }]);
}

/**
 * The asks a `decide` carries, under the Case lock (Return asks): refused at the field on an
 * Outcome that does not return, on a Process without `returnAsks`, outside the candidates, twice,
 * or naming a run of this Case that did not suggest it; else numbered "1" to "n", each worded by
 * its template, or in the reviewer's words for `other`. None, or an empty list, is dropped; a
 * decision the engine refuses carries none, its refusal being the engine's to answer.
 */
export async function asksForDecide(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: DecideBody,
  input: Extract<CommandInput, { command: "decide" }>,
): Promise<StoredReturnAsk[] | undefined> {
  const given = b.asks;
  if (!given?.length) return undefined;
  const reopened = reopenedBy(ctx, loaded, input);
  if (!Array.isArray(reopened)) return undefined;
  refuseUnasked(loaded, input, ["asks"]);
  const list = await candidates(ctx.tx, loaded, reopened);
  const suggesters = await rows<{ id: string; check_id: string }>(
    ctx.tx,
    sql`SELECT id, check_id FROM check_runs WHERE case_id = ${loaded.row.id} AND moment = 'return' AND result = 'clear'
         AND id = ANY(${uuidArray(given.flatMap((a) => (a.check_run_id ? [a.check_run_id] : [])))})`,
  );
  const issues = given.flatMap((a, i) => problemsOf(a, i, given, list, suggesters));
  if (issues.length) throw invalidFields(issues);
  return given.map((a, i) => ({
    id: String(i + 1),
    about: a.about,
    text:
      "other" in a.about
        ? (a.text as string)
        : (list.find((c) => c.key === keyOf(a.about))?.text as string),
    origin: a.origin,
    ...(a.check_run_id ? { check_run_id: a.check_run_id } : {}),
  }));
}

/** What is wrong with the `i`th ask of `given`, at its field. */
function problemsOf(
  a: z.output<typeof NewReturnAsk>,
  i: number,
  given: z.output<typeof NewReturnAsk>[],
  list: Candidate[],
  suggesters: { id: string; check_id: string }[],
): Issue[] {
  if ("other" in a.about) return [];
  const key = keyOf(a.about);
  const at = (field: string, message: string) => [{ path: ["asks", i, field], message }];
  if (!list.some((c) => c.key === key))
    return at("about", "That is not something this return can ask for.");
  if (given.findIndex((g) => !("other" in g.about) && keyOf(g.about) === key) < i)
    return at("about", "Each thing is asked for once.");
  const suggester = suggesters.find((r) => r.id === a.check_run_id);
  if (a.check_run_id && suggester?.check_id !== `suggest:${key}`)
    return at("check_run_id", "That check run did not suggest this ask.");
  return [];
}
