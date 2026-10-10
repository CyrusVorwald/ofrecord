import type { Requirement } from "@ofrecord/schemas";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import {
  AddButton,
  ClosedCard,
  fieldId,
  focusAfterRemoving,
  movesOf,
  OpenCard,
  partActions,
} from "@/components/card-stack";
import { Facts } from "@/components/facts";
import { Check, Select, selectOptions, TextareaField, TextField } from "@/components/fields";
import { checksAt } from "@/lib/check-draft";
import { kindLabels, kinds } from "@/lib/format";
import { marked } from "@/lib/process-check";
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
import { documentTypeList, formList, policyList, roleList } from "@/lib/tables";
import { Applicability } from "./applicability";
import { CheckStack } from "./check-stack";
import { type Editing, Marks, partNotes, unnamed } from "./part-card";
import { type Option, ReferencePicker } from "./reference-picker";

export function RequirementCard({ id, editing }: { id: string; editing: Editing }) {
  const { moves, move } = movesOf(editing, id, moveRequirement);
  if (editing.openId === id)
    return <OpenRequirement id={id} editing={editing} moves={moves} move={move} />;
  return (
    <ClosedCard id={id} stack={editing} move={move}>
      {editing.sentenceOf("requirements", id)}
      <Marks
        problems={editing.problems.filter(
          (p) => p.target?.section === "requirements" && p.target.id === id,
        )}
      />
    </ClosedCard>
  );
}

/**
 * The findings an open requirement's card shows: those about it but when it applies, which is in
 * its sentence or in place of its fields, and those about one of its own Checks, which that
 * Check's card shows.
 */
function findingsOf({ definition, findings }: Editing, id: string) {
  const own = checksAt(definition, { section: "requirements", id }).map((c) => c.id);
  return findings.filter(
    (f) =>
      f.requirementIds?.includes(id) &&
      f.code !== "applicability-explained" &&
      !f.checkIds?.some((c) => own.includes(c)),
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
  const r = definition.requirements.find((x) => x.id === id) as Requirement;
  const roles = useSuspenseQuery(roleList).data.items.map((role) => role.name);
  const policies = useSuspenseQuery(policyList(editing.projectId)).data.items.filter(
    (p) => !p.archived_at,
  );
  const types = useSuspenseQuery(documentTypeList).data.items.filter((t) => !t.archived_at);
  const forms = useSuspenseQuery(formList(editing.projectId)).data.items;
  const problems = marked(editing.problems, { section: "requirements", id });
  const update = (patch: Partial<Requirement>) =>
    change((def) => updateRequirement(def, id, patch));
  const others = definition.requirements.filter((x) => x.id !== id);
  const asOptions = (parts: { id: string; name: string }[], group?: string): Option[] =>
    parts.map((p) => ({ value: p.id, label: p.name, ...(group ? { group } : {}) }));
  const decisions = decisionsOf(r);
  const documents = r.requires?.documents ?? [];
  const findings = findingsOf(editing, id);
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
  const picker = (
    name: string,
    props: Omit<ComponentProps<typeof ReferencePicker>, "id" | "className">,
  ) => <ReferencePicker id={fieldId(id, name)} className="md:col-span-2" {...props} />;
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
        {selectOptions(kinds.map((kind) => [kind, kindLabels[kind]]))}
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
          {selectOptions(
            [...new Set([...roles, r.assignment.role])].flatMap((x) => (x ? [[x, x]] : [])),
          )}
        </Select>
      ) : (
        <div className="flex flex-col gap-1">
          <Facts facts={[["Who is asked", r.assignment.members.join(", ")]]} />
          <p className="text-muted-foreground">Edited through the API.</p>
        </div>
      )}
      <Select
        id={fieldId(id, "satisfiedBy")}
        problem={problems.satisfiedBy}
        label="Decisions needed"
        value={decisions}
        onChange={(value) => update({ satisfiedBy: satisfactionOf(value) })}
      >
        {selectOptions(
          [...new Set(["1", "2", "3", "4", "5", decisions])].map((n) => [
            n,
            n === "all" ? "Everyone asked" : n,
          ]),
        )}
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
        {selectOptions((definition.stages ?? []).map((s) => [s.id, s.name || unnamed.stages]))}
      </Select>
      {picker("dependsOn", {
        label: "Waits for",
        problem: problems.dependsOn,
        options: [
          ...asOptions(others, "Requirements"),
          ...asOptions(definition.milestones, "Milestones"),
        ],
        value: r.dependsOn ?? [],
        onChange: (dependsOn) => update({ dependsOn }),
      })}
      <Applicability
        id={fieldId(id, "appliesWhen")}
        requirement={r}
        editing={editing}
        problem={problems.appliesWhen}
        onChange={(appliesWhen) => update({ appliesWhen })}
      />
      {picker("distinctFrom", {
        label: "Different decider from",
        problem: problems.distinctFrom,
        options: asOptions(others),
        value: r.distinctFrom ?? [],
        onChange: (distinctFrom) => update({ distinctFrom }),
      })}
      {picker("requires", {
        label: "Documents",
        problem: problems.requires,
        options: types.map((t) => ({ value: t.slug, label: t.name })),
        value: [...new Set(documents.map((d) => d.type))],
        onChange: (chosen) =>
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
      })}
      {picker("forms", {
        label: "Forms",
        problem: problems["requires.forms"],
        options: forms.filter((f) => !f.archived_at).map((f) => ({ value: f.slug, label: f.name })),
        value: r.requires?.forms ?? [],
        onChange: (chosen) =>
          update({ requires: { ...r.requires, forms: chosen.length ? chosen : undefined } }),
      })}
      {picker("cites", {
        label: "Cites",
        problem: problems.cites,
        options: policies.map((p) => ({ value: p.slug, label: p.name })),
        value: r.cites ?? [],
        onChange: (cites) => update({ cites }),
      })}
      <TextField
        id={fieldId(id, "deadlineHours")}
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
      {r.discretionary &&
        picker("plannableBy", {
          label: "May be added by",
          problem: problems.plannableBy,
          options: roles.map((role) => ({ value: role, label: role })),
          value: r.plannableBy ?? [],
          onChange: (chosen) => update({ plannableBy: chosen.length ? chosen : undefined }),
        })}
      <CheckStack place={{ section: "requirements", id }} label="Checks" editing={editing} />
      <TextareaField
        id={fieldId(id, "description")}
        label="Description"
        problem={problems.description}
        value={r.description ?? ""}
        onChange={(event) => update({ description: event.target.value })}
        className="md:col-span-2"
      />
    </OpenCard>
  );
}

export function AddRequirementButton({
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
