import { offerSentence, requesterSentence } from "@ofrecord/engine";
import { type Answer, topAnswer } from "@ofrecord/ports";
import type { CheckRunView, ProcessDefinition } from "@ofrecord/schemas";
import type { runChecks } from "@ofrecord/schemas/contracts/checks";
import type { AcceptedType, ReadType } from "@ofrecord/schemas/file-type";
import type { z } from "zod";
import { parseValue } from "./compare.ts";
import type { Planned } from "./sources.ts";
import { storedRun } from "./views.ts";

/**
 * The files a new case's form holds (wave 7; docs/assisted-submission.md, Where Checks run;
 * docs/interaction-standard.md, EF-3 and EF-5): before any case exists, each file is read through
 * its type's Checks over the text `read-upload` kept, and a file with no type is classified by a
 * built-in `choice` Check, through the same model port, threshold, and steering probe as every
 * Check. Runs are keyed by their inputs' hashes as every run is, so a submit over the same text
 * reuses them rather than asking again.
 */

/** The id of the built-in Check that proposes a file's document type. */
export const DOCUMENT_TYPE_CHECK = "document-type";

/** A file the form holds, as `run-checks` names it. */
type FormFile = NonNullable<z.output<typeof runChecks.input>["files"]>[number];

/** The files the form holds, read for the classifier and their types' Checks. */
export interface IntakeFiles {
  planned: Planned[];
  /** For each file, in order: its type by rule or name, and the planned run that classifies it. */
  files: { file: FormFile; read: ReadType | null; classify: number | null }[];
  /** The currency of each currency field, which a value found in a file is offered in. */
  currencies: Record<string, string | null>;
  /** The document types the case takes, as the form's type menu offers them. */
  accepts: AcceptedType[];
  definition: ProcessDefinition;
}

/** A file's type as answered: by rule, by its name, or proposed by a Check. */
type FileType = { slug: string; source: ReadType["source"] | "check" };

/** The view of the run at `index`, the views in planned order after the form's own. */
const at = (views: CheckRunView[], offset: number, index: number | null) =>
  index === null ? undefined : views[offset + index];

/** What a classifying run proposes: its top choice when sure and not steered; else nothing. */
export function proposal(
  run:
    | Pick<CheckRunView, "answers" | "check_snapshot" | "result" | "steering_suspected">
    | undefined,
): FileType | null {
  const answer = (run?.answers ?? []).find((a) => a.id === DOCUMENT_TYPE_CHECK) as
    | Answer
    | undefined;
  if (!run || run.steering_suspected || run.result !== "clear" || !answer) return null;
  const { answer: asked } = run.check_snapshot;
  const top = asked.type === "choice" ? topAnswer(asked, answer) : null;
  return top ? { slug: top, source: "check" } : null;
}

/** The value a field takes from what a value Check found, by the field's type. */
function fieldValueOf(kind: string, found: string, currency: string | null): unknown {
  if (kind === "text") return parseValue("text", found)?.text ?? null;
  const parsed = parseValue(kind === "date" ? "date" : "amount", found);
  if (!parsed) return null;
  if (kind === "date")
    return new Date(Number(parsed.value) * 86_400_000).toISOString().slice(0, 10);
  return currency ? { amount: parsed.value, currency } : Number(parsed.value);
}

/**
 * Each file's type and the values its Checks offer, from the views of the planned runs, which
 * follow `offset` form runs: a classifier's proposal unless it was unsure or steered; a value a
 * Check found offered under the field it compares, never filled, and marked when the field holds
 * another (docs/interaction-standard.md, EF-3).
 */
export function fileAnswers(intake: IntakeFiles, views: CheckRunView[], offset: number) {
  const files = intake.files.map((f) => {
    const run = at(views, offset, f.classify);
    const type: FileType | null = proposal(run) ?? f.read;
    return {
      file_id: f.file.file_id,
      type: type
        ? {
            slug: type.slug,
            source: type.source,
            check_run_id: type.source === "check" ? (run?.id ?? null) : null,
          }
        : null,
      // A file written to steer its Check needs a person to look at it, as the engine says.
      sentence: run?.steering_suspected ? requesterSentence(storedRun(run)) : null,
    };
  });
  const offers = views.slice(offset).flatMap((run) => {
    const { answer } = run.check_snapshot;
    const compared = run.compared;
    const file = run.inputs.find((i) => i.source === "document_text")?.ref.file_ids?.[0];
    if (answer.type !== "value" || !("field" in answer.compare.with)) return [];
    if (!compared?.found || compared.parsed === null || !file || compared.outcome === true)
      return [];
    if (run.steering_suspected || compared.taken) return [];
    const slug = answer.compare.with.field;
    const value = fieldValueOf(answer.of, compared.found, intake.currencies[slug] ?? null);
    if (value === null) return [];
    const document = run.inputs.find((i) => i.source === "document_text")?.label ?? "file";
    return [
      {
        field: slug,
        value,
        sentence: offerSentence(document, compared.parsed),
        check_run_id: run.id,
        file_id: file,
        differs: compared.outcome === false,
      },
    ];
  });
  const accepts = [...intake.accepts].sort((a, b) => Number(b.missing) - Number(a.missing));
  return { files, offers, accepts };
}
