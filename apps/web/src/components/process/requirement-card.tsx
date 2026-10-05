import type { Requirement } from "@ofrecord/schemas";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ClosedCard, fieldId, OpenCard } from "@/components/card-stack";
import { Facts } from "@/components/facts";
import { FieldProblem } from "@/components/field-problem";
import { Check, Select, TextField } from "@/components/settings/fields";
import { kindLabels } from "@/lib/format";
import {
  decisionsOf,
  moveRequirement,
  removeRequirement,
  satisfactionOf,
  setStageOf,
  stackOf,
  stageOf,
  updateRequirement,
} from "@/lib/process-draft";
import { documentTypeList, policyList, roleList } from "@/lib/tables";
import { Applicability } from "./applicability";
import {
  AddButton,
  type Editing,
  focusAfterRemoving,
  movesOf,
  partActions,
  partNotes,
  unnamed,
} from "./part-card";
import { type Option, ReferencePicker } from "./reference-picker";

const kinds = Object.keys(kindLabels) as Requirement["kind"][];

export function RequirementCard({ id, editing }: { id: string; editing: Editing }) {
  const { moves, move } = movesOf(editing, id, moveRequirement);
  if (editing.openId === id)
    return <OpenRequirement id={id} editing={editing} moves={moves} move={move} />;
  return (
    <ClosedCard id={id} stack={editing} move={move}>
      {editing.sentenceOf("requirements", id)}
    </ClosedCard>
  );
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function OpenRequirement({
  id,
  editing,
  moves,
  move,
}: {
  id: string;
  editing: Editing;
  moves: (-1 | 1)[];
  move: (delta: -1 | 1) => void;
}) {
  const { definition, change, focusOn } = editing;
  const index = definition.requirements.findIndex((r) => r.id === id);
  const r = definition.requirements[index] as Requirement;
  const roles = useSuspenseQuery(roleList).data.items.map((role) => role.name);
  const policies = useSuspenseQuery(policyList(editing.projectId)).data.items.filter(
    (p) => !p.archived_at,
  );
  const types = useSuspenseQuery(documentTypeList).data.items.filter((t) => !t.archived_at);
  const problems = editing.problems.requirements[index] ?? {};
  const update = (patch: Partial<Requirement>) =>
    change((def) => updateRequirement(def, id, patch));
  const others = definition.requirements.filter((x) => x.id !== id);
  const asOptions = (parts: { id: string; name: string }[], group?: string): Option[] =>
    parts.map((p) => ({ value: p.id, label: p.name, ...(group ? { group } : {}) }));
  const decisions = decisionsOf(r);
  const documents = r.requires?.documents ?? [];
  // When it applies is in the sentence, or in place of its fields.
  const findings = editing.findings.filter(
    (f) => f.requirementIds?.includes(id) && f.code !== "applicability-explained",
  );
  const preserved =
    r.outcomes !== undefined ||
    r.requireSignIn !== undefined ||
    r.reassignableByAssignee !== undefined ||
    r.requires?.evidence !== undefined ||
    documents.some((d) => d.min !== undefined || d.role !== undefined) ||
    definition.impact?.perRequirement?.[id] !== undefined;
  const remove = () => {
    const order = stackOf(definition).flatMap((g) => g.tiers.flat());
    change((def) => removeRequirement(def, id));
    focusAfterRemoving(editing, order, id, "editor-heading");
  };
  const pickers: {
    name: string;
    label: string;
    problem: string | undefined;
    options: Option[];
    value: string[];
    set: (value: string[]) => void;
  }[] = [
    {
      name: "waits",
      label: "Waits for",
      problem: problems.dependsOn,
      options: [
        ...asOptions(others, "Requirements"),
        ...asOptions(definition.milestones, "Milestones"),
      ],
      value: r.dependsOn ?? [],
      set: (dependsOn) => update({ dependsOn }),
    },
    {
      name: "distinct",
      label: "Different decider from",
      problem: problems.distinctFrom,
      options: asOptions(others),
      value: r.distinctFrom ?? [],
      set: (distinctFrom) => update({ distinctFrom }),
    },
    {
      name: "documents",
      label: "Documents",
      problem: problems.requires,
      options: types.map((t) => ({ value: t.slug, label: t.name })),
      value: [...new Set(documents.map((d) => d.type))],
      set: (chosen) =>
        update({
          requires: {
            ...r.requires,
            documents: [
              ...documents.filter((d) => chosen.includes(d.type)),
              ...chosen
                .filter((t) => !documents.some((d) => d.type === t))
                .map((type) => ({ type })),
            ],
          },
        }),
    },
    {
      name: "cites",
      label: "Cites",
      problem: problems.cites,
      options: policies.map((p) => ({ value: p.slug, label: p.name })),
      value: r.cites ?? [],
      set: (cites) => update({ cites }),
    },
  ];
  const picker = (p: (typeof pickers)[number]) => (
    <ReferencePicker
      key={p.name}
      id={fieldId(id, p.name)}
      label={p.label}
      problem={p.problem}
      options={p.options}
      value={p.value}
      onChange={p.set}
      className="md:col-span-2"
    />
  );
  return (
    <OpenCard
      id={id}
      stack={editing}
      label={r.name || unnamed.requirements}
      name={r.name}
      onName={(name) => update({ name })}
      nameProblem={problems.name}
      sentence={editing.sentenceOf("requirements", id)}
      notes={partNotes(
        findings,
        (r.outcomes || preserved) && (
          <>
            {r.outcomes && (
              <Facts facts={[["Outcomes", r.outcomes.map((o) => o.name).join(", ")]]} />
            )}
            {preserved && <p>Some settings of this requirement are edited through the API.</p>}
          </>
        ),
      )}
      actions={partActions(id, moves, move, remove)}
      className="md:basis-full"
    >
      <Select
        id={fieldId(id, "kind")}
        problem={problems.kind}
        label="Kind"
        value={r.kind}
        onChange={(kind) => update({ kind: kind as Requirement["kind"] })}
      >
        {kinds.map((kind) => (
          <NativeSelectOption key={kind} value={kind}>
            {kindLabels[kind]}
          </NativeSelectOption>
        ))}
      </Select>
      {"role" in r.assignment ? (
        <Select
          id={fieldId(id, "assignment")}
          problem={problems.assignment}
          label="Who is asked"
          value={r.assignment.role}
          onChange={(role) => update({ assignment: { role } })}
        >
          {!r.assignment.role && <NativeSelectOption value="">Choose a role</NativeSelectOption>}
          {[...new Set([...roles, r.assignment.role])].filter(Boolean).map((role) => (
            <NativeSelectOption key={role} value={role}>
              {role}
            </NativeSelectOption>
          ))}
        </Select>
      ) : (
        <div className="flex flex-col gap-1">
          <Facts facts={[["Who is asked", r.assignment.members.join(", ")]]} />
          <p className="text-muted-foreground">Edited through the API.</p>
        </div>
      )}
      <Select
        id={fieldId(id, "decisions")}
        problem={problems.satisfiedBy}
        label="Decisions needed"
        value={decisions}
        onChange={(value) => update({ satisfiedBy: satisfactionOf(value) })}
      >
        {[...new Set(["1", "2", "3", "4", "5", decisions])].map((n) => (
          <NativeSelectOption key={n} value={n}>
            {n === "all" ? "Everyone asked" : n}
          </NativeSelectOption>
        ))}
      </Select>
      <Select
        id={fieldId(id, "stage")}
        label="Stage"
        value={stageOf(definition, id)?.id ?? ""}
        onChange={(stage) => {
          change((def) => setStageOf(def, id, stage || null));
          focusOn(fieldId(id, "stage"));
        }}
      >
        <NativeSelectOption value="">No stage</NativeSelectOption>
        {(definition.stages ?? []).map((s) => (
          <NativeSelectOption key={s.id} value={s.id}>
            {s.name || unnamed.stages}
          </NativeSelectOption>
        ))}
      </Select>
      {pickers.slice(0, 1).map(picker)}
      <Applicability
        id={fieldId(id, "applies")}
        requirement={r}
        editing={editing}
        problem={problems.appliesWhen}
        onChange={(appliesWhen) => update({ appliesWhen })}
      />
      {pickers.slice(1).map(picker)}
      <TextField
        id={fieldId(id, "deadline")}
        label="Due within hours"
        type="number"
        min={1}
        inputMode="numeric"
        value={r.deadlineHours ?? ""}
        onChange={(event) =>
          update({
            deadlineHours: event.target.value === "" ? undefined : Number(event.target.value),
          })
        }
        problem={problems.deadlineHours}
      />
      <div className="flex flex-col gap-3 md:justify-end">
        <Check
          label="Mandatory"
          id={fieldId(id, "mandatory")}
          checked={r.enforcement === "mandatory"}
          onChange={(on) => update({ enforcement: on ? "mandatory" : undefined })}
        />
        <Check
          label="Added only when needed"
          id={fieldId(id, "discretionary")}
          checked={r.discretionary === true}
          onChange={(on) => update({ discretionary: on })}
        />
      </div>
      <Field data-invalid={problems.description ? true : undefined} className="md:col-span-2">
        <FieldLabel htmlFor={fieldId(id, "description")}>Description</FieldLabel>
        <Textarea
          id={fieldId(id, "description")}
          value={r.description ?? ""}
          onChange={(event) => update({ description: event.target.value })}
          aria-invalid={problems.description ? true : undefined}
          aria-describedby={
            problems.description ? `${fieldId(id, "description")}-error` : undefined
          }
          className="text-foreground"
        />
        <FieldProblem id={fieldId(id, "description")} problem={problems.description} />
      </Field>
    </OpenCard>
  );
}

export function AddRequirement({
  stage,
  editing,
}: {
  stage: { id: string; name: string } | null;
  editing: Editing;
}) {
  return (
    <AddButton
      onClick={() => editing.add(stage?.id ?? null)}
      aria-label={stage ? `Add requirement to ${stage.name || unnamed.stages}` : undefined}
    >
      {stage || !editing.definition.stages?.length
        ? "Add requirement"
        : "Add requirement with no stage"}
    </AddButton>
  );
}
