import type { Finding, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { cn } from "@ofrecord/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { Facts } from "@/components/facts";
import { FieldProblem } from "@/components/field-problem";
import { TextField } from "@/components/settings/fields";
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
import { cardClass } from "./definition-view";
import { type Option, ReferencePicker } from "./reference-picker";

type Definition = ProcessDefinition;
const kinds = Object.keys(kindLabels) as Requirement["kind"][];

/** What a requirement's card needs of the editor around it. */
export interface Editing {
  projectId: string;
  definition: Definition;
  change: (edit: (def: Definition) => Definition) => void;
  /** Adds an empty requirement to a stage, or to none, and opens its card. */
  add: (stageId: string | null) => void;
  sentenceOf: (id: string) => string;
  openId: string | null;
  open: (id: string) => void;
  close: (id: string) => void;
  /** Focuses the element with this id once the page shows it. */
  focusOn: (id: string) => void;
  /** A 400's problems by requirement index and field. */
  problems: Record<number, Record<string, string>>;
  findings: Finding[];
  itemProps: (id: string) => {
    ref: (element: HTMLElement | null) => void;
    tabIndex: number;
    onFocus: () => void;
    onKeyDown: (event: KeyboardEvent) => void;
  };
}

export const cardId = (id: string) => `requirement-card-${id}`;
const fieldId = (id: string, field: string) => `requirement-${id}-${field}`;
export const nameFieldId = (id: string) => fieldId(id, "name");

export function RequirementCard({ id, editing }: { id: string; editing: Editing }) {
  const { definition, change, focusOn, itemProps } = editing;
  const moves = ([-1, 1] as const).filter(
    (delta) => moveRequirement(definition, id, delta) !== definition,
  );
  const move = (delta: -1 | 1) => {
    if (!moves.includes(delta)) return;
    change((def) => moveRequirement(def, id, delta));
    focusOn(editing.openId === id ? fieldId(id, delta < 0 ? "up" : "down") : cardId(id));
  };
  if (editing.openId === id)
    return <OpenCard id={id} editing={editing} moves={moves} move={move} />;
  const props = itemProps(id);
  return (
    <button
      type="button"
      id={cardId(id)}
      {...props}
      onKeyDown={(event) => {
        if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault();
          move(event.key === "ArrowUp" ? -1 : 1);
        } else props.onKeyDown(event);
      }}
      onClick={() => editing.open(id)}
      className={cn(
        cardClass,
        "px-3 py-2.5 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
      )}
    >
      {editing.sentenceOf(id)}
    </button>
  );
}

function OpenCard({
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
  const problems = editing.problems[index] ?? {};
  const update = (patch: Partial<Requirement>) =>
    change((def) => updateRequirement(def, id, patch));
  const others = definition.requirements.filter((x) => x.id !== id);
  const asOptions = (parts: { id: string; name: string }[], group?: string): Option[] =>
    parts.map((p) => ({ value: p.id, label: p.name, ...(group ? { group } : {}) }));
  const decisions = decisionsOf(r);
  const documents = r.requires?.documents ?? [];
  const findings = editing.findings.filter((f) => f.requirementIds?.includes(id));
  const preserved =
    r.outcomes !== undefined ||
    r.requireSignIn !== undefined ||
    r.reassignableByAssignee !== undefined ||
    r.requires?.evidence !== undefined ||
    documents.some((d) => d.min !== undefined || d.role !== undefined) ||
    definition.impact?.perRequirement?.[id] !== undefined;
  const remove = () => {
    const order = stackOf(definition).flatMap((g) => g.tiers.flat());
    const at = order.indexOf(id);
    const next = order[at + 1] ?? order[at - 1];
    change((def) => removeRequirement(def, id));
    focusOn(next ? cardId(next) : "editor-heading");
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
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if ((event.target as HTMLElement).closest('[aria-expanded="true"]')) return;
    event.preventDefault();
    editing.close(id);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in the card closes it.
    <div onKeyDown={onKeyDown} className={cn(cardClass, "flex flex-col gap-4 p-3 md:basis-full")}>
      <p className="font-medium">{editing.sentenceOf(id)}</p>
      <fieldset aria-label={r.name || "Unnamed requirement"} className="grid gap-4 md:grid-cols-2">
        <TextField
          id={fieldId(id, "name")}
          label="Name"
          value={r.name}
          onChange={(event) => update({ name: event.target.value })}
          problem={problems.name}
        />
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
              {s.name}
            </NativeSelectOption>
          ))}
        </Select>
        {pickers.map((p) => (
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
        ))}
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
      </fieldset>
      {(r.outcomes || findings.length > 0 || preserved) && (
        <div className="flex flex-col gap-2 text-muted-foreground">
          {r.outcomes && <Facts facts={[["Outcomes", r.outcomes.map((o) => o.name).join(", ")]]} />}
          {findings.map((f) => (
            <p key={f.code} className="text-pretty">
              {f.message}
            </p>
          ))}
          {preserved && <p>Some settings of this requirement are edited through the API.</p>}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {moves.map((delta) => (
          <Button
            key={delta}
            id={fieldId(id, delta < 0 ? "up" : "down")}
            variant="outline"
            size="sm"
            touch
            onClick={() => move(delta)}
          >
            {delta < 0 ? "Move up" : "Move down"}
          </Button>
        ))}
        <Button variant="ghost" size="sm" touch onClick={remove} className="text-destructive">
          Remove
        </Button>
      </div>
    </div>
  );
}

export function Select({
  id,
  label,
  problem,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  problem?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <Field data-invalid={problem ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <NativeSelect
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? `${id}-error` : undefined}
        data-touch
        className="w-full text-foreground"
      >
        {children}
      </NativeSelect>
      <FieldProblem id={id} problem={problem} />
    </Field>
  );
}

function Check({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Field orientation="horizontal">
      <Checkbox id={id} checked={checked} onCheckedChange={onChange} />
      <FieldLabel htmlFor={id} className="items-center font-normal max-md:min-h-11">
        {label}
      </FieldLabel>
    </Field>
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
    <Button
      variant="outline"
      size="sm"
      touch
      onClick={() => editing.add(stage?.id ?? null)}
      aria-label={stage ? `Add requirement to ${stage.name}` : undefined}
      className="self-start"
    >
      <PlusIcon aria-hidden />
      {stage || !editing.definition.stages?.length
        ? "Add requirement"
        : "Add requirement with no stage"}
    </Button>
  );
}
