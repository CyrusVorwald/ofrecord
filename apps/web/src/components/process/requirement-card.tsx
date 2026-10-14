import type { Requirement } from "@ofrecord/schemas";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type ComponentProps, useState } from "react";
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
  isJudgement,
  kindPatch,
  moveRequirement,
  removeRequirement,
  satisfactionOf,
  setStageOf,
  stackOf,
  stageOf,
  updateRequirement,
} from "@/lib/process-draft";
import { useSession } from "@/lib/session";
import { attributeList, documentTypeList, formList, policyList, roleList } from "@/lib/tables";
import { Applicability } from "./applicability";
import { CheckStack } from "./check-stack";
import { type Editing, Marks, partNotes, renewOf, unnamed } from "./part-card";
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
        renewOf(editing, "requirements", id),
      )}
      actions={partActions(id, moves, move, remove)}
      className="md:basis-full"
    >
      <Select
        id={fieldId(id, "kind")}
        problem={problems.kind}
        label="Kind"
        value={r.kind}
        onChange={(kind) => update(kindPatch(kind as Requirement["kind"]))}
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
        <Unedited label="Who is asked" policy={r.assignment} editing={editing} />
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
      <Forms id={id} requirement={r} editing={editing} problems={problems} update={update} />
      {picker("cites", {
        label: "Cites",
        problem: problems.cites,
        options: policies.map((p) => ({ value: p.slug, label: p.name })),
        value: r.cites ?? [],
        onChange: (cites) => update({ cites }),
      })}
      <Opens id={id} requirement={r} editing={editing} problems={problems} update={update} />
      <Deadline id={id} requirement={r} editing={editing} problems={problems} update={update} />
      <Fallback id={id} requirement={r} editing={editing} problems={problems} update={update} />
      <div className="flex flex-col gap-3 md:justify-end">
        <Separation
          id={id}
          requirement={r}
          saved={editing.saved?.requirements.find((p) => p.id === r.id)}
          update={update}
        />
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
      <MayBeAddedBy id={id} requirement={r} roles={roles} problems={problems} update={update} />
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

interface FieldsProps {
  id: string;
  requirement: Requirement;
  editing: Editing;
  problems: Partial<Record<string, string>>;
  update: (patch: Partial<Requirement>) => void;
}

/** The forms a requirement asks a response of, from the project's. */
function Forms({ id, requirement: r, editing, problems, update }: FieldsProps) {
  const forms = useSuspenseQuery(formList(editing.projectId)).data.items;
  return (
    <ReferencePicker
      id={fieldId(id, "forms")}
      className="md:col-span-2"
      label="Forms"
      problem={problems["requires.forms"]}
      options={forms.filter((f) => !f.archived_at).map((f) => ({ value: f.slug, label: f.name }))}
      value={r.requires?.forms ?? []}
      onChange={(chosen) =>
        update({ requires: { ...r.requires, forms: chosen.length ? chosen : undefined } })
      }
    />
  );
}

/** Who besides route holders may add a requirement added only when needed, from the roles. */
function MayBeAddedBy({
  id,
  requirement: r,
  roles,
  problems,
  update,
}: Omit<FieldsProps, "editing"> & { roles: string[] }) {
  if (!r.discretionary) return null;
  return (
    <ReferencePicker
      id={fieldId(id, "plannableBy")}
      className="md:col-span-2"
      label="May be added by"
      problem={problems.plannableBy}
      options={roles.map((role) => ({ value: role, label: role }))}
      value={r.plannableBy ?? []}
      onChange={(chosen) => update({ plannableBy: chosen.length ? chosen : undefined })}
    />
  );
}

/**
 * Whether the person who submitted the case is kept from deciding a review or approval, on unless an Organization
 * owner turns it off (docs/process-definition.md, Separation of duties): anyone else is told so
 * once it is off, before the save is refused, but only where the save would be refused, as the
 * server judges it (`separationTurnedOff`): the box was on in the version the draft is edited
 * from, or the requirement is new there or was no review or approval. A requirement already off
 * there may be saved by anyone, so it says nothing.
 */
function Separation({
  id,
  requirement: r,
  saved,
  update,
}: Pick<FieldsProps, "id" | "requirement" | "update"> & { saved: Requirement | undefined }) {
  const owner = useSession().permissions.organization.includes("org.manage");
  if (!isJudgement(r.kind)) return null;
  const on = r.distinctFromSubmitter === true;
  const turnsOff =
    !on && (!saved || !isJudgement(saved.kind) || saved.distinctFromSubmitter === true);
  return (
    <div className="flex flex-col gap-1">
      <Check
        label="Not decided by the person who submitted the case"
        id={fieldId(id, "distinctFromSubmitter")}
        checked={on}
        onChange={(checked) => update({ distinctFromSubmitter: checked })}
      />
      {turnsOff && !owner && (
        <p className="text-muted-foreground">Only an organization owner can turn this off.</p>
      )}
    </div>
  );
}

/** Which kind of deadline a requirement has, as the Due select names it. */
const dueKindOf = (r: Requirement): string => {
  if (r.deadlineFrom) return "fact";
  if (r.deadlineBusinessDays !== undefined) return "business";
  return r.deadlineHours !== undefined ? "hours" : "";
};

/** A number field's value as the definition holds it: none when empty. */
const numberOf = (value: string) => (value === "" ? undefined : Number(value));

type Escalation = NonNullable<Requirement["escalation"]>;

type FromFact = NonNullable<Requirement["deadlineFrom"]>;

/** The date attributes a day may count from, the archived left out. */
const useDates = (editing: Editing) =>
  useSuspenseQuery(
    attributeList({ object_id: editing.objectId, process_id: editing.processId }),
  ).data.items.filter((a) => !a.archived_at && a.type === "date");

/** A day counted from a date attribute: the attribute, then months and days after it. */
function FactDay({
  id,
  field,
  label,
  from,
  dates,
  problem,
  onChange,
  counts = ["Months after", "Days after"],
}: {
  id: string;
  field: "deadlineFrom" | "opensFrom";
  label: string;
  /** The months' and days' labels. */
  counts?: [string, string];
  from: FromFact;
  dates: { slug: string; name: string }[];
  problem: string | undefined;
  onChange: (from: FromFact) => void;
}) {
  const count = (part: "months" | "days", partLabel: string) => (
    <TextField
      id={fieldId(id, `${field}-${part}`)}
      label={partLabel}
      type="number"
      min={0}
      inputMode="numeric"
      value={from[part] ?? ""}
      onChange={(event) => onChange({ ...from, [part]: numberOf(event.target.value) })}
      problem={undefined}
    />
  );
  return (
    <>
      <Select
        id={fieldId(id, field)}
        label={label}
        value={from.fact}
        onChange={(fact) => onChange({ ...from, fact })}
        problem={problem}
      >
        {!from.fact && <NativeSelectOption value="">Choose a date attribute</NativeSelectOption>}
        {selectOptions([
          ...dates.map((a): [string, string] => [a.slug, a.name]),
          // A fact no date attribute has any more is kept as saved, by its slug.
          ...(from.fact && !dates.some((a) => a.slug === from.fact)
            ? [[from.fact, from.fact] as [string, string]]
            : []),
        ])}
      </Select>
      {count("months", counts[0])}
      {count("days", counts[1])}
    </>
  );
}

/** When a requirement opens (2): when it is asked, or on a day counted from a date attribute. */
function Opens({ id, requirement: r, editing, problems, update }: FieldsProps) {
  const dates = useDates(editing);
  const from = r.opensFrom;
  if (!from && dates.length === 0) return null;
  return (
    <>
      <Select
        id={fieldId(id, "opens")}
        label="Opens"
        value={from ? "fact" : ""}
        onChange={(kind) => update({ opensFrom: kind ? { fact: "" } : undefined })}
        problem={undefined}
      >
        <NativeSelectOption value="">When it is asked</NativeSelectOption>
        <NativeSelectOption value="fact">After a date</NativeSelectOption>
      </Select>
      {from && (
        <FactDay
          id={id}
          field="opensFrom"
          label="Opens after"
          counts={["Opens months after", "Opens days after"]}
          from={from}
          dates={dates}
          problem={problems.opensFrom}
          onChange={(opensFrom) => update({ opensFrom })}
        />
      )}
    </>
  );
}

/**
 * When a requirement falls due, and whom it then escalates to (docs/client-architecture.md, The
 * process editor). The kind is held here, so an hours field emptied to retype stays.
 */
function Deadline({ id, requirement: r, editing, problems, update }: FieldsProps) {
  const dates = useDates(editing);
  const from = r.deadlineFrom;
  const [due, setDue] = useState(dueKindOf(r));
  const choose = (kind: string) => {
    setDue(kind);
    update({
      deadlineHours: undefined,
      deadlineBusinessDays: undefined,
      deadlineFrom: kind === "fact" ? { fact: "" } : undefined,
      ...(kind ? {} : { escalation: undefined }),
    });
  };
  return (
    <>
      <Select id={fieldId(id, "due")} label="Due" value={due} onChange={choose} problem={undefined}>
        <NativeSelectOption value="">No deadline</NativeSelectOption>
        <NativeSelectOption value="business">Business days after it opens</NativeSelectOption>
        <NativeSelectOption value="hours">Hours after it opens</NativeSelectOption>
        {(due === "fact" || dates.length > 0) && (
          <NativeSelectOption value="fact">After a date</NativeSelectOption>
        )}
      </Select>
      {due === "business" && (
        <TextField
          id={fieldId(id, "deadlineBusinessDays")}
          label="Due within business days"
          type="number"
          min={1}
          inputMode="numeric"
          value={r.deadlineBusinessDays ?? ""}
          onChange={(event) => update({ deadlineBusinessDays: numberOf(event.target.value) })}
          problem={problems.deadlineBusinessDays}
        />
      )}
      {due === "hours" && (
        <TextField
          id={fieldId(id, "deadlineHours")}
          label="Due within hours"
          type="number"
          min={1}
          inputMode="numeric"
          value={r.deadlineHours ?? ""}
          onChange={(event) => update({ deadlineHours: numberOf(event.target.value) })}
          problem={problems.deadlineHours}
        />
      )}
      {from && (
        <>
          <FactDay
            id={id}
            field="deadlineFrom"
            label="Due after"
            from={from}
            dates={dates}
            problem={problems.deadlineFrom}
            onChange={(deadlineFrom) => update({ deadlineFrom })}
          />
          <Check
            label="Or the next business day"
            id={fieldId(id, "nextBusinessDay")}
            checked={from.nextBusinessDay === true}
            onChange={(on) =>
              update({ deadlineFrom: { ...from, nextBusinessDay: on || undefined } })
            }
          />
        </>
      )}
      {due && (
        <Escalation id={id} requirement={r} editing={editing} problems={problems} update={update} />
      )}
    </>
  );
}

/** Whom a policy the editor does not edit asks: its members, the people invited for a Party attribute, by its name (2), or an installed app (ADR 0014). */
function Unedited({
  label,
  policy,
  editing,
}: {
  label: string;
  policy: Exclude<Requirement["assignment"], { role: string }>;
  editing: Editing;
}) {
  const attributes = useSuspenseQuery(
    attributeList({ object_id: editing.objectId, process_id: editing.processId }),
  ).data.items;
  const asked =
    "partyAttribute" in policy
      ? `The people invited for ${attributes.find((a) => a.slug === policy.partyAttribute)?.name ?? policy.partyAttribute}`
      : "app" in policy
        ? `The app ${policy.app}`
        : policy.members.join(", ");
  return (
    <div className="flex flex-col gap-1">
      <Facts facts={[[label, asked]]} />
      <p className="text-muted-foreground">Edited through the API.</p>
    </div>
  );
}

/** Whom a requirement with a deadline escalates to, a role, and how many hours after it is overdue. */
function Escalation({ id, requirement: r, editing, problems, update }: FieldsProps) {
  const roles = useSuspenseQuery(roleList).data.items.map((role) => role.name);
  const escalation = r.escalation;
  const to = escalation?.to;
  if (to && !("role" in to)) return <Unedited label="Escalate to" policy={to} editing={editing} />;
  return (
    <>
      <Select
        id={fieldId(id, "escalation")}
        label="Escalate to"
        value={to?.role ?? ""}
        onChange={(role) =>
          update({ escalation: role ? ({ ...escalation, to: { role } } as Escalation) : undefined })
        }
        problem={problems.escalation}
      >
        <NativeSelectOption value="">No one</NativeSelectOption>
        {selectOptions(
          [...new Set([...roles, to?.role ?? ""])].flatMap((x) => (x ? [[x, x]] : [])),
        )}
      </Select>
      {escalation && (
        <TextField
          id={fieldId(id, "escalation-hours")}
          label="Hours after it is overdue"
          type="number"
          min={1}
          inputMode="numeric"
          value={escalation.afterHours ?? ""}
          onChange={(event) =>
            update({
              escalation: { ...escalation, afterHours: numberOf(event.target.value) } as Escalation,
            })
          }
          problem={undefined}
        />
      )}
    </>
  );
}

/**
 * Whom a review or approval asks when separation of duties leaves no one else to decide it, as when
 * the submitter is its only approver (docs/process-definition.md, Fallback), as Ramp names a
 * fallback approver: a role, offered only where a rule of separation is on.
 */
function Fallback({ id, requirement: r, editing, problems, update }: FieldsProps) {
  const roles = useSuspenseQuery(roleList).data.items.map((role) => role.name);
  const to = r.fallback;
  const separated = r.distinctFromSubmitter === true || (r.distinctFrom?.length ?? 0) > 0;
  if (!to && (!isJudgement(r.kind) || !separated)) return null;
  if (to && !("role" in to))
    return <Unedited label="If no one else may decide" policy={to} editing={editing} />;
  return (
    <Select
      id={fieldId(id, "fallback")}
      label="If no one else may decide"
      value={to?.role ?? ""}
      onChange={(role) => update({ fallback: role ? { role } : undefined })}
      problem={problems.fallback}
    >
      <NativeSelectOption value="">Wait for someone</NativeSelectOption>
      {selectOptions([...new Set([...roles, to?.role ?? ""])].flatMap((x) => (x ? [[x, x]] : [])))}
    </Select>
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
