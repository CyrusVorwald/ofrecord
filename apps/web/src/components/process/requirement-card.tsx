import type { Requirement } from "@ofrecord/schemas";
import { isJudgement } from "@ofrecord/schemas/lists";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type ComponentProps, useState } from "react";
import { AddButton } from "@/components/add-button";
import {
  ClosedCard,
  fieldId,
  movesOf,
  OpenCard,
  partActions,
  removeCard,
  StackedCard,
} from "@/components/card-stack";
import { type ChipOption, ChipPicker } from "@/components/chip-picker";
import { Check, Select, selectOptions, TextareaField } from "@/components/fields";
import { NumberField } from "@/components/number-field";
import { checksAt } from "@/lib/check-draft";
import { kindLabels, kinds } from "@/lib/format";
import { citeOptions } from "@/lib/policies";
import { marked } from "@/lib/process-check";
import {
  decisionsOf,
  kindPatch,
  moveRefusal,
  moveRequirement,
  removeRequirement,
  satisfactionOf,
  setSameTime,
  setStageOf,
  stackOf,
  stageOf,
  stepAbove,
  updateRequirement,
} from "@/lib/process-draft";
import { administersOrganization, useSession } from "@/lib/session";
import {
  checksSummary,
  decidersSummary,
  descriptionSummary,
  documentsSummary,
  escalationSummary,
  orderSummary,
  policySummary,
  type StepNames,
  whenNeededSummary,
  whenSummary,
} from "@/lib/step-summaries";
import { attributeList, documentTypeList, formList, policyList, roleList } from "@/lib/tables";
import { Applicability } from "./applicability";
import { checkCardId } from "./check-card";
import { CheckStack } from "./check-stack";
import { OutcomesSetting } from "./outcomes-table";
import { type Editing, Marks, partNotes, renewOf, unnamed } from "./part-card";
import {
  askedNow,
  EvidenceSetting,
  PolicyField,
  RequirementImpactSetting,
  Setting,
  SignInSetting,
} from "./requirement-settings";

/** Why Move up or Move down is not offered, where the column would offer it (review S2). */
const refusedMoves = (definition: Editing["definition"], id: string) => {
  const said = ([-1, 1] as const).flatMap((d) => moveRefusal(definition, id, d) ?? []);
  return said.length > 0 && said.map((s) => <p key={s}>{s}</p>);
};

/** Removes a step, said with Undo, focus going to the next card (AU-2). */
const removeStep = (editing: Editing, id: string) =>
  removeCard(
    editing,
    {
      id,
      name: editing.definition.requirements.find((x) => x.id === id)?.name || unnamed.requirements,
      order: stackOf(editing.definition).flatMap((g) => g.tiers.flat()),
      fallback: "editor-heading",
    },
    (def) => removeRequirement(def, id),
  );

export function RequirementCard({ id, editing }: { id: string; editing: Editing }) {
  const named = editing.definition.requirements.find((x) => x.id === id)?.name;
  const { moves, move } = movesOf(editing, id, moveRequirement, named || unnamed.requirements);
  return (
    <StackedCard
      isOpen={editing.openId === id}
      closed={
        <ClosedCard id={id} stack={editing} move={move} remove={() => removeStep(editing, id)}>
          {editing.sentenceOf("requirements", id)}
          <Marks
            problems={editing.problems.filter(
              (p) => p.target?.section === "requirements" && p.target.id === id,
            )}
          />
        </ClosedCard>
      }
    >
      <OpenRequirement id={id} editing={editing} moves={moves} move={move} />
    </StackedCard>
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
  const asOptions = (parts: { id: string; name: string }[], group?: string): ChipOption[] =>
    parts.map((p) => ({ value: p.id, label: p.name, ...(group ? { group } : {}) }));
  const decisions = decisionsOf(r);
  const documents = r.requires?.documents ?? [];
  const findings = findingsOf(editing, id);
  const settings = { id, requirement: r, editing, problems, update };
  const names = useStepNames(editing, policies, types);
  const remove = () => removeStep(editing, id);
  const picker = (
    name: string,
    props: Omit<ComponentProps<typeof ChipPicker>, "id" | "className">,
  ) => <ChipPicker id={fieldId(id, name)} className="md:col-span-2" {...props} />;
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
        refusedMoves(definition, id),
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
      <PolicyField
        id={fieldId(id, "assignment")}
        label="Who is asked"
        policy={r.assignment}
        // A party's people and an app submit or acknowledge, never judge (verification).
        kinds={
          isJudgement(r.kind) ? ["role", "members"] : ["role", "members", "partyAttribute", "app"]
        }
        editing={editing}
        problem={problems.assignment}
        description={askedNow(r.assignment, editing.holders)}
        onChange={(assignment) => assignment && update({ assignment })}
      />
      <Deadline
        key={editing.base ?? ""}
        id={id}
        requirement={r}
        editing={editing}
        problems={problems}
        update={update}
      />
      {/* The rest folded, each row closed to what it holds (authoring A15), as ServiceNow's
          approval step keeps five inputs in view and Outcomes here is already one row. */}
      <Setting
        id={fieldId(id, "when-row")}
        title="When it applies"
        summary={whenSummary(
          r,
          editing.findings.find(
            (f) => f.code === "applicability-explained" && f.requirementIds?.includes(id),
          )?.message,
        )}
        opened={!!problems.appliesWhen}
      >
        <Applicability
          id={fieldId(id, "appliesWhen")}
          requirement={r}
          editing={editing}
          problem={problems.appliesWhen}
          onChange={(appliesWhen) => update({ appliesWhen })}
        />
      </Setting>
      <Setting
        id={fieldId(id, "order-row")}
        title="Order and stage"
        summary={orderSummary(r, stageOf(definition, id)?.name, names)}
        opened={!!problems.dependsOn}
      >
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
        <SameTime id={id} editing={editing} />
        {picker("dependsOn", {
          label: "Waits for",
          problem: problems.dependsOn,
          options: [
            ...asOptions(others, "Steps"),
            ...asOptions(definition.milestones, "Milestones"),
          ],
          value: r.dependsOn ?? [],
          onChange: (dependsOn) => update({ dependsOn }),
        })}
      </Setting>
      <Setting
        id={fieldId(id, "deciders-row")}
        title="Who decides"
        summary={decidersSummary(r, names)}
        opened={!!(problems.satisfiedBy || problems.distinctFrom)}
      >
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
        {picker("distinctFrom", {
          label: "Different decider from",
          problem: problems.distinctFrom,
          options: asOptions(others),
          value: r.distinctFrom ?? [],
          onChange: (distinctFrom) => update({ distinctFrom }),
        })}
        <div className="flex flex-col gap-3">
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
          <AccessCodeCheck id={id} requirement={r} update={update} />
        </div>
      </Setting>
      <Setting
        id={fieldId(id, "documents-row")}
        title="Documents and forms"
        summary={documentsSummary(r, names)}
        opened={!!(problems.requires || problems["requires.forms"])}
      >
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
      </Setting>
      <Setting
        id={fieldId(id, "policy-row")}
        title="Policy"
        summary={policySummary(r, names)}
        opened={!!problems.cites}
      >
        {picker("cites", {
          label: "Cites",
          problem: problems.cites,
          options: citeOptions(policies),
          value: r.cites ?? [],
          onChange: (cites) => update({ cites }),
        })}
      </Setting>
      <Setting
        id={fieldId(id, "escalation-row")}
        title="Opening, escalation and fallback"
        summary={escalationSummary(r)}
        opened={!!(problems.opensFrom || problems.escalation || problems.fallback)}
      >
        <Opens id={id} requirement={r} editing={editing} problems={problems} update={update} />
        {dueKindOf(r) ? (
          <Escalation
            id={id}
            requirement={r}
            editing={editing}
            problems={problems}
            update={update}
          />
        ) : (
          <p className="text-muted-foreground md:col-span-2">
            A step with a deadline can escalate once it is overdue.
          </p>
        )}
        <Fallback id={id} requirement={r} editing={editing} problems={problems} update={update} />
      </Setting>
      <Setting
        id={fieldId(id, "when-needed-row")}
        title="Added only when needed"
        summary={whenNeededSummary(r)}
        opened={!!problems.plannableBy}
      >
        <Check
          label="Added only when needed"
          id={fieldId(id, "discretionary")}
          checked={r.discretionary === true}
          onChange={(on) => update({ discretionary: on })}
        />
        <MayBeAddedBy id={id} requirement={r} roles={roles} problems={problems} update={update} />
      </Setting>
      <Setting
        id={fieldId(id, "checks-row")}
        title="Checks"
        summary={checksSummary(r)}
        // Open while one of its Checks is, as when a finding opens it (reachTarget).
        opened={checksAt(definition, { section: "requirements", id }).some(
          (c) => editing.checkOpen[0] === checkCardId({ section: "requirements", id }, c.id),
        )}
      >
        <div className="md:col-span-2">
          <CheckStack place={{ section: "requirements", id }} label="Checks" editing={editing} />
        </div>
      </Setting>
      <Setting
        id={fieldId(id, "description-row")}
        title="Description"
        summary={descriptionSummary(r)}
        opened={!!problems.description}
      >
        <TextareaField
          id={fieldId(id, "description")}
          label="Description"
          problem={problems.description}
          value={r.description ?? ""}
          onChange={(event) => update({ description: event.target.value })}
          className="md:col-span-2"
        />
      </Setting>
      <OutcomesSetting {...settings} />
      <EvidenceSetting {...settings} />
      <SignInSetting {...settings} />
      <RequirementImpactSetting {...settings} />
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

/**
 * Whether the people invited for a party enter an access code before their page shows the
 * requirement (wave 7, `requireAccessCode`); offered only where a party's people are asked.
 */
function AccessCodeCheck({
  id,
  requirement: r,
  update,
}: Pick<FieldsProps, "id" | "requirement" | "update">) {
  if (!("partyAttribute" in r.assignment)) return null;
  return (
    <Check
      label="Ask for an access code"
      id={fieldId(id, "requireAccessCode")}
      checked={r.requireAccessCode === true}
      onChange={(on) => update({ requireAccessCode: on || undefined })}
      description="Whoever the case is for sets it when the case starts. Their email waits for it."
    />
  );
}

/** The forms a requirement asks a response of, from the project's. */
function Forms({ id, requirement: r, editing, problems, update }: FieldsProps) {
  const forms = useSuspenseQuery(formList(editing.projectId)).data.items;
  return (
    <ChipPicker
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
    <ChipPicker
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
  const owner = administersOrganization(useSession());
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
    <NumberField
      id={fieldId(id, `${field}-${part}`)}
      label={partLabel}
      min={0}
      step={1}
      inputMode="numeric"
      value={from[part]}
      onValue={(n) => onChange({ ...from, [part]: n })}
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
 * When a requirement falls due, and whom it then escalates to (docs/client/process-editor.md, The
 * process editor). The kind is held here, so an hours field emptied to retype stays; whenever the
 * draft names a kind, as after Undo, it is the one held. Keyed by the version the draft is edited
 * from, so a move onto another starts it again.
 */
function Deadline({ id, requirement: r, editing, problems, update }: FieldsProps) {
  const dates = useDates(editing);
  const from = r.deadlineFrom;
  const held = dueKindOf(r);
  const [chosen, setChosen] = useState(held);
  if (held && held !== chosen) setChosen(held);
  const due = held || chosen;
  const choose = (kind: string) => {
    setChosen(kind);
    update({
      deadlineHours: undefined,
      deadlineBusinessDays: undefined,
      deadlineFrom: kind === "fact" ? { fact: "" } : undefined,
      ...(kind ? {} : { escalation: undefined }),
    });
  };
  return (
    <>
      <Select id={fieldId(id, "due")} label="Due" value={due} onChange={choose}>
        <NativeSelectOption value="">No deadline</NativeSelectOption>
        <NativeSelectOption value="business">Business days after it opens</NativeSelectOption>
        <NativeSelectOption value="hours">Hours after it opens</NativeSelectOption>
        {(due === "fact" || dates.length > 0) && (
          <NativeSelectOption value="fact">After a date</NativeSelectOption>
        )}
      </Select>
      {due === "business" && (
        <NumberField
          id={fieldId(id, "deadlineBusinessDays")}
          label="Due within business days"
          min={1}
          step={1}
          inputMode="numeric"
          value={r.deadlineBusinessDays}
          onValue={(deadlineBusinessDays) => update({ deadlineBusinessDays })}
          problem={problems.deadlineBusinessDays}
        />
      )}
      {due === "hours" && (
        <NumberField
          id={fieldId(id, "deadlineHours")}
          label="Due within hours"
          min={1}
          step={1}
          inputMode="numeric"
          value={r.deadlineHours}
          onValue={(deadlineHours) => update({ deadlineHours })}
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
    </>
  );
}

/** Whom a requirement with a deadline escalates to, by any policy of people, and how many hours after it is overdue. */
function Escalation({ id, requirement: r, editing, problems, update }: FieldsProps) {
  const escalation = r.escalation;
  return (
    <>
      <PolicyField
        id={fieldId(id, "escalation")}
        label="Escalate to"
        none="No one"
        policy={escalation?.to}
        kinds={["role", "members", "partyAttribute"]}
        editing={editing}
        problem={problems.escalation}
        onChange={(to) =>
          update({ escalation: to ? ({ ...escalation, to } as Escalation) : undefined })
        }
      />
      {escalation && (
        <NumberField
          id={fieldId(id, "escalation-hours")}
          label="Hours after it is overdue"
          min={1}
          step={1}
          inputMode="numeric"
          value={escalation.afterHours}
          onValue={(afterHours) =>
            update({ escalation: { ...escalation, afterHours } as Escalation })
          }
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
  const separated = r.distinctFromSubmitter === true || (r.distinctFrom?.length ?? 0) > 0;
  if (!r.fallback && (!isJudgement(r.kind) || !separated)) return null;
  return (
    <PolicyField
      id={fieldId(id, "fallback")}
      label="If no one else may decide"
      none="Wait for someone"
      policy={r.fallback}
      kinds={["role", "members"]}
      editing={editing}
      problem={problems.fallback}
      onChange={(fallback) => update({ fallback })}
    />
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
      aria-label={stage ? `Add step to ${stage.name || unnamed.stages}` : undefined}
    >
      {stage || !editing.definition.stages?.length ? "Add step" : "Add step with no stage"}
    </AddButton>
  );
}

/** The names a folded row's summary reads, by id (authoring A15). */
function useStepNames(
  editing: Editing,
  policies: { slug: string; name: string }[],
  types: { slug: string; name: string }[],
): StepNames {
  const forms = useSuspenseQuery(formList(editing.projectId)).data.items;
  const byId = (rows: { id: string; name: string }[]) =>
    Object.fromEntries(rows.map((p) => [p.id, p.name || unnamed.requirements]));
  const bySlug = (rows: { slug: string; name: string }[]) =>
    Object.fromEntries(rows.map((p) => [p.slug, p.name]));
  const { definition } = editing;
  return {
    parts: { ...byId(definition.requirements), ...byId(definition.milestones) },
    milestones: byId(definition.milestones),
    stages: byId(definition.stages ?? []),
    policies: bySlug(policies),
    types: bySlug(types),
    forms: bySlug(forms),
  };
}

/**
 * "At the same time as Budget review" (authoring A12): on, the step waits for what the step above
 * waits for, so the two run together; off, it waits for that step. Absent for the column's first.
 */
function SameTime({ id, editing }: { id: string; editing: Editing }) {
  const above = stepAbove(editing.definition, id);
  if (!above) return null;
  const name =
    editing.definition.requirements.find((r) => r.id === above.id)?.name || unnamed.requirements;
  return (
    <Check
      label={`At the same time as ${name}`}
      id={fieldId(id, "same-time")}
      checked={above.sameTime}
      onChange={(on) => editing.change((def) => setSameTime(def, id, on))}
    />
  );
}
