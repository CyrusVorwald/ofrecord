import type { Check, CheckAnswer } from "@ofrecord/schemas";
import { checksCeilings } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import {
  AddButton,
  type CardStack,
  ClosedCard,
  fieldId,
  movesOf,
  OpenCard,
  partActions,
  removeCard,
} from "@/components/card-stack";
import { FieldProblem } from "@/components/field-problem";
import {
  Check as Checkbox,
  Select,
  selectOptions,
  TextareaField,
  TextField,
} from "@/components/fields";
import {
  inputKey,
  inputOf,
  moveCheck,
  type Place,
  removeCheck,
  updateCheck,
} from "@/lib/check-draft";
import { answerTypeLabels, ceilingLabels, comparisonLabels, valueKindLabels } from "@/lib/format";
import { isAt, marked } from "@/lib/process-check";
import { patched, uniqueId } from "@/lib/process-draft";
import {
  attributeList,
  bySlugProjectFirst,
  documentTypeList,
  formList,
  formVersionList,
} from "@/lib/tables";
import { type Editing, Marks, partNotes } from "./part-card";
import type { Option } from "./reference-picker";
import { ReferencePicker } from "./reference-picker";

const UNNAMED = "Unnamed check";

/** A Check's card id, apart from every part's, by where the Check is held. */
export const checkCardId = (place: Place, id: string) => `check-${place.section}-${place.id}-${id}`;
/** The settings a Check is authored at; Off is the ceiling's alone. */
const settings = checksCeilings.filter((c) => c !== "off");
/** A row of the open card's own, its fields side by side from `md`. */
const row = "grid gap-4 md:col-span-2 md:grid-cols-4";
/** What an emptied optional value is: no key at all, as the version saved it. */
const none = new Set<string>();

type Answer<T extends CheckAnswer["type"]> = Extract<CheckAnswer, { type: T }>;
type Compared = Answer<"value">["compare"]["with"];
/** What an answer's parts are drawn with: its setter, the ids of its fields, their problems, and focus. */
interface Parts {
  set: (answer: CheckAnswer) => void;
  at: (field: string) => string;
  problems: Record<string, string>;
  focusOn: (id: string) => void;
}

/**
 * A Check's card in its place's stack (docs/client-architecture.md, Checks): closed, its name and
 * setting, and any problem a save named in it; open, its fields and every finding about it.
 */
export function CheckCard(props: {
  check: Check;
  place: Place;
  editing: Editing;
  stack: CardStack;
  order: string[];
  addId: string;
}) {
  const { check, place, editing, stack } = props;
  const id = checkCardId(place, check.id);
  const { moves, move } = movesOf(
    { ...editing, openId: stack.openId },
    id,
    (def, _id, delta) => moveCheck(def, place, check.id, delta),
    `the check ${check.name || UNNAMED}`,
  );
  if (stack.openId === id) return <OpenCheck {...props} moves={moves} move={move} />;
  return (
    <ClosedCard id={id} stack={stack} move={move} className="flex flex-wrap gap-x-2 md:flex-none">
      <span className="min-w-0 flex-1">{check.name || UNNAMED}</span>{" "}
      <span className="text-muted-foreground">{ceilingLabels[check.setting]}</span>
      <Marks
        problems={editing.problems.filter((p) => isAt(p.target, { ...place, check: check.id }))}
      />
    </ClosedCard>
  );
}

function OpenCheck({
  check,
  place,
  editing,
  stack,
  order,
  addId,
  moves,
  move,
}: ComponentProps<typeof CheckCard> & { moves: (-1 | 1)[]; move: (delta: -1 | 1) => void }) {
  const { change } = editing;
  const id = checkCardId(place, check.id);
  const at = (field: string) => fieldId(id, field);
  const problems = marked(editing.problems, { ...place, check: check.id });
  const inputs = useInputs(place, editing);
  const update = (patch: Partial<Check>) =>
    change((def) => updateCheck(def, place, check.id, patch));
  const remove = () =>
    removeCard(
      { change, focusOn: stack.focusOn },
      { id, name: `the check ${check.name || UNNAMED}`, order, fallback: addId },
      (def) => removeCheck(def, place, check.id),
    );
  const parts = {
    set: (answer: CheckAnswer) => update({ answer }),
    at,
    problems,
    focusOn: stack.focusOn,
  };
  return (
    <OpenCard
      id={id}
      stack={stack}
      label={check.name || UNNAMED}
      name={check.name}
      onName={(name) => update({ name })}
      nameProblem={problems.name}
      notes={partNotes(editing.findings.filter((f) => f.checkIds?.includes(check.id)))}
      actions={partActions(id, moves, move, remove)}
      className="md:flex-none"
    >
      <TextField
        id={at("question")}
        label="Question"
        problem={problems.question}
        value={check.question}
        onChange={(event) => update({ question: event.target.value })}
      />
      <Select
        id={at("answer")}
        label="Answer type"
        problem={problems.answer}
        value={check.answer.type}
        onChange={(type) => update({ answer: starter(type as CheckAnswer["type"]) })}
      >
        {selectOptions(Object.entries(answerTypeLabels))}
      </Select>
      <div className={row}>
        <AnswerFields answer={check.answer} parts={parts} compared={inputs.compared} />
      </div>
      <ReferencePicker
        id={at("reads")}
        label="Reads"
        problem={problems.reads}
        options={inputs.reads}
        value={check.reads.map(inputKey)}
        onChange={(keys) => update({ reads: keys.map(inputOf) })}
        className="md:col-span-2"
      />
      <div className={row}>
        <Select
          id={at("setting")}
          label="Setting"
          problem={problems.setting}
          value={check.setting}
          onChange={(setting) => update({ setting: setting as Check["setting"] })}
        >
          {selectOptions(settings.map((s) => [s, ceilingLabels[s]]))}
        </Select>
        <NumberField
          id={at("threshold")}
          label="Threshold, 0 to 1"
          value={check.threshold}
          onValue={(threshold) => update({ threshold })}
          problem={problems.threshold}
          fraction
        />
        {check.setting === "decide" && (
          <NumberField
            id={at("sample")}
            label="Sample, share 0 to 1"
            value={check.sample}
            onValue={(sample) => update({ sample })}
            problem={problems.sample}
            fraction
          />
        )}
      </div>
      <TextareaField
        id={at("advice")}
        label="Advice"
        problem={problems.advice}
        value={check.advice ?? ""}
        onChange={(event) => update({ advice: event.target.value })}
        className="md:col-span-2"
      />
    </OpenCard>
  );
}

/** A new answer of `type`, empty wherever the author has a choice to make, which the check marks. */
const starter = (type: CheckAnswer["type"]): CheckAnswer =>
  type === "choice"
    ? { type, choices: [], expect: [] }
    : type === "value"
      ? { type, of: "number", compare: { op: "=", with: { field: "" } } }
      : ({ type } as CheckAnswer);

/** The parts of the answer's type, one component each. */
function AnswerFields({
  answer,
  parts,
  compared,
}: {
  answer: CheckAnswer;
  parts: Parts;
  compared: Option[];
}) {
  if (answer.type === "choice") return <ChoiceFields answer={answer} {...parts} />;
  if (answer.type === "score") return <ScoreFields answer={answer} {...parts} />;
  if (answer.type === "value")
    return <ValueFields answer={answer} {...parts} compared={compared} />;
  return (
    <Select
      id={parts.at("answer.expect")}
      label="Expected answer"
      problem={parts.problems["answer.expect"]}
      value={answer.expect ?? "yes"}
      onChange={(expect) => parts.set({ ...answer, expect: expect as "yes" | "no" })}
    >
      <NativeSelectOption value="yes">Yes</NativeSelectOption>
      <NativeSelectOption value="no">No</NativeSelectOption>
    </Select>
  );
}

/**
 * Each choice's label and whether it raises no concern, with Add choice, which focuses the new
 * label, and Remove, which focuses the next label, else the one before, else Add choice.
 */
function ChoiceFields({
  answer,
  set,
  at,
  problems,
  focusOn,
}: Parts & { answer: Answer<"choice"> }) {
  const { choices, expect } = answer;
  const label = (i: number) => at(`answer.choices.${i}.label`);
  const add = () => {
    const id = uniqueId(
      "choice",
      choices.map((c) => c.id),
    );
    set({ ...answer, choices: [...choices, { id, label: "" }] });
    focusOn(label(choices.length));
  };
  return (
    <FieldSet id={at("answer.choices")} tabIndex={-1} className="gap-3 outline-none md:col-span-4">
      <FieldLegend variant="label">Choices</FieldLegend>
      {choices.map((c, i) => (
        <div key={c.id} className="flex flex-col gap-2 md:flex-row md:items-end">
          <TextField
            id={label(i)}
            label={`Choice ${i + 1}`}
            value={c.label}
            problem={problems[`answer.choices.${i}.label`]}
            onChange={(event) =>
              set({
                ...answer,
                choices: choices.map((x) =>
                  x.id === c.id ? { ...x, label: event.target.value } : x,
                ),
              })
            }
          />
          <Checkbox
            id={at(`choice-${c.id}-expect`)}
            label={
              <>
                <span aria-hidden>Raises no concern</span>
                <span className="sr-only">Raises no concern: {c.label || `Choice ${i + 1}`}</span>
              </>
            }
            checked={expect.includes(c.id)}
            onChange={(on) =>
              set({ ...answer, expect: on ? [...expect, c.id] : expect.filter((x) => x !== c.id) })
            }
          />
          <Button
            variant="ghost"
            size="sm"
            touch
            aria-label={`Remove choice ${i + 1}`}
            onClick={() => {
              set({
                ...answer,
                choices: choices.filter((x) => x.id !== c.id),
                expect: expect.filter((x) => x !== c.id),
              });
              focusOn(
                choices.length > 1 ? label(Math.min(i, choices.length - 2)) : at("add-choice"),
              );
            }}
            className="self-start md:self-auto"
          >
            Remove
          </Button>
        </div>
      ))}
      <AddButton id={at("add-choice")} onClick={add}>
        Add choice
      </AddButton>
      <FieldProblem id={at("answer.choices")} problem={problems["answer.choices"]} />
    </FieldSet>
  );
}

function ScoreFields({ answer, set, at, problems }: Parts & { answer: Answer<"score"> }) {
  const field = (key: "min" | "max" | "expectAtLeast", label: string) => (
    <NumberField
      id={at(`answer.${key}`)}
      label={label}
      value={answer[key]}
      onValue={(value) => set(patched(answer, { [key]: value }, none))}
      problem={problems[`answer.${key}`]}
    />
  );
  return (
    <>
      {field("min", "Minimum")}
      {field("max", "Maximum")}
      {field("expectAtLeast", "Least with no concern")}
    </>
  );
}

/** A value's kind, its comparison, the field or fact it is compared with, and the margin. */
function ValueFields({
  answer,
  set,
  at,
  problems,
  compared,
}: Parts & { answer: Answer<"value">; compared: Option[] }) {
  const { compare } = answer;
  const groups = [...new Set(compared.map((o) => o.group))];
  const withKey = inputKey(compare.with);
  return (
    <>
      <Select
        id={at("answer.of")}
        label="Kind"
        value={answer.of}
        onChange={(of) => set({ ...answer, of: of as Answer<"value">["of"] })}
      >
        {selectOptions(Object.entries(valueKindLabels))}
      </Select>
      <Select
        id={at("answer.compare.op")}
        label="Comparison"
        value={compare.op}
        onChange={(op) => set({ ...answer, compare: { ...compare, op: op as typeof compare.op } })}
      >
        {selectOptions(Object.entries(comparisonLabels))}
      </Select>
      <Select
        id={at("answer.compare.with")}
        label="Compared with"
        problem={problems["answer.compare.with"]}
        value={withKey}
        onChange={(key) =>
          set({ ...answer, compare: { ...compare, with: inputOf(key) as Compared } })
        }
      >
        {!compared.some((o) => o.value === withKey) && (
          <NativeSelectOption value={withKey}>{Object.values(compare.with)[0]}</NativeSelectOption>
        )}
        {groups.map((group) => (
          <optgroup key={group} label={group}>
            {selectOptions(
              compared.flatMap((o) => (o.group === group ? [[o.value, o.label]] : [])),
            )}
          </optgroup>
        ))}
      </Select>
      <NumberField
        id={at("answer.compare.within")}
        label="Within, in the value's unit"
        value={compare.within}
        onValue={(within) => set({ ...answer, compare: patched(compare, { within }, none) })}
        problem={problems["answer.compare.within"]}
        min={0}
      />
    </>
  );
}

/** A number input, empty for none; a share from 0 to 1 by twentieths with `fraction`. */
function NumberField({
  value,
  onValue,
  fraction,
  ...field
}: {
  id: string;
  label: string;
  value: number | undefined;
  onValue: (value: number | undefined) => void;
  problem: string | undefined;
  fraction?: boolean;
  min?: number;
}) {
  return (
    <TextField
      type="number"
      {...(fraction ? { min: 0, max: 1, step: 0.05 } : { step: "any" })}
      {...field}
      value={value ?? ""}
      onChange={(event) =>
        onValue(event.target.value === "" ? undefined : Number(event.target.value))
      }
    />
  );
}

/** A form's fields, as its current version holds them; none for a form no read has. */
function useFormFields(projectId: string, slug: string) {
  const form = bySlugProjectFirst(useSuspenseQuery(formList(projectId)).data.items, slug);
  const [versions] = useSuspenseQueries({
    queries: [form].flatMap((f) => (f ? [formVersionList(f.id)] : [])),
  });
  return versions?.data.items.find((v) => v.id === form?.current_version_id)?.schema.fields ?? [];
}

/** An input's options with its kind after each label, where a field and a fact may share one. */
const kinded = (options: Option[], kind: string) =>
  options.map((o) => ({ ...o, label: `${o.label} (${kind})` }));

/**
 * What a Check at `place` may read, and a value Check be compared with (docs/assisted-submission.md,
 * The Check): a form's fields; a document type, then the facts and the intake form's fields; a
 * requirement's documents, then the facts, the intake form's fields, and the reason for return.
 */
function useInputs(place: Place, editing: Editing): { reads: Option[]; compared: Option[] } {
  const { definition } = editing;
  const fields = useFormFields(
    editing.projectId,
    place.section === "forms" ? place.id : definition.intake,
  ).map((f) => ({ value: inputKey({ field: f.slug }), label: f.label, group: "Fields" }));
  const facts = useSuspenseQuery(
    attributeList({ object_id: editing.objectId, process_id: editing.processId }),
  ).data.items.flatMap((a) =>
    a.archived_at ? [] : [{ value: inputKey({ fact: a.slug }), label: a.name, group: "Facts" }],
  );
  const types = useSuspenseQuery(documentTypeList).data.items;
  if (place.section === "forms") return { reads: fields, compared: fields };
  const documents: { type: string; role?: string | undefined }[] =
    place.section === "documentTypes"
      ? [{ type: place.id }]
      : (definition.requirements.find((r) => r.id === place.id)?.requires?.documents ?? []);
  const asked = documents.map(({ type, role }) => ({
    value: inputKey(role ? { document: type, role } : { document: type }),
    label: [types.find((t) => t.slug === type)?.name ?? type, role].filter(Boolean).join(", "),
    group: "Documents",
  }));
  const reason =
    place.section === "requirements"
      ? [{ value: inputKey({ returnReason: true }), label: "Reason for return" }]
      : [];
  return {
    reads: [...asked, ...kinded(facts, "attribute"), ...kinded(fields, "field"), ...reason],
    compared: [...facts, ...fields],
  };
}
