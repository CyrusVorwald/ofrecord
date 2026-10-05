import type { Finding, Milestone, ProcessDefinition, Stage } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { cn } from "@ofrecord/ui/lib/utils";
import { FlagIcon, PlusIcon } from "lucide-react";
import type { ComponentProps, KeyboardEvent, ReactNode } from "react";
import { FieldProblem } from "@/components/field-problem";
import { TextField } from "@/components/settings/fields";
import type { useListNavigation } from "@/hooks/use-list-navigation";
import type { Problems } from "@/lib/process-check";
import { movePart, type Part, removeMilestone, removeStage, updatePart } from "@/lib/process-draft";
import { cardClass } from "./definition-view";
import { ReferencePicker } from "./reference-picker";

type Definition = ProcessDefinition;
export type Section = "requirements" | Part;
/** What a part with no name is called where its name would show. */
export const unnamed: Record<Section, string> = {
  requirements: "Unnamed requirement",
  stages: "Unnamed stage",
  milestones: "Unnamed milestone",
};

/** What a part's card needs of the editor around it. */
export interface Editing {
  projectId: string;
  objectId: string;
  processId: string;
  definition: Definition;
  change: (edit: (def: Definition) => Definition) => void;
  /** Adds an empty requirement to a stage, or to none, and opens its card. */
  add: (stageId: string | null) => void;
  /** The part's sentence as the server last rendered it, or as its version saved it, else its name. */
  sentenceOf: (section: Section, id: string) => string;
  openId: string | null;
  open: (id: string) => void;
  close: (id: string) => void;
  /** Focuses the element with this id once the page shows it. */
  focusOn: (id: string) => void;
  /** A 400's problems by part index and field. */
  problems: Problems;
  findings: Finding[];
  itemProps: ReturnType<typeof useListNavigation>["itemProps"];
}

/** A part's fields after its name, set through `update`, marked with a 400's `problems`. */
export type Fields<P> = (
  part: P,
  update: (patch: Partial<P>) => void,
  problems: Record<string, string>,
) => ReactNode;

/** Ids are unique across requirements, stages, and milestones, so one scheme serves them all. */
export const cardId = (id: string) => `card-${id}`;
export const fieldId = (id: string, field: string) => `part-${id}-${field}`;
export const nameFieldId = (id: string) => fieldId(id, "name");

type Mover = (def: Definition, id: string, delta: -1 | 1) => Definition;

/**
 * The moves that change the draft, and the move, which keeps focus on what moved: on its card, or
 * on the same button while it can move further, else on the other.
 */
export function movesOf(editing: Editing, id: string, mover: Mover) {
  const { definition, change, focusOn } = editing;
  const moves = ([-1, 1] as const).filter((delta) => mover(definition, id, delta) !== definition);
  const move = (delta: -1 | 1) => {
    if (!moves.includes(delta)) return;
    const moved = mover(definition, id, delta);
    change(() => moved);
    const again = mover(moved, id, delta) !== moved;
    focusOn(editing.openId === id ? fieldId(id, delta < 0 === again ? "up" : "down") : cardId(id));
  };
  return { moves, move };
}

/**
 * A closed part: a button that opens it, its sentence the label, a card unless `bare`; Alt with an
 * arrow moves it, and the rest of the keys move through the list's roving focus.
 */
export function ClosedCard({
  id,
  editing,
  move,
  bare,
  className,
  ...props
}: {
  id: string;
  editing: Editing;
  move: (delta: -1 | 1) => void;
  bare?: boolean;
} & ComponentProps<"button">) {
  const { onKeyDown, ...roving } = editing.itemProps(id);
  return (
    <button
      type="button"
      id={cardId(id)}
      {...props}
      {...roving}
      onKeyDown={(event) => {
        if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault();
          move(event.key === "ArrowUp" ? -1 : 1);
        } else onKeyDown(event);
      }}
      onClick={() => editing.open(id)}
      className={cn(
        "text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        !bare && cn(cardClass, "px-3 py-2.5 hover:bg-muted"),
        className,
      )}
    />
  );
}

/**
 * An open part: its sentence over its name and its other fields, then `notes` and the findings
 * about it, then Move up, Move down, and, when `remove` is given, Remove; a card unless `bare`, its
 * fields then in one row. Escape anywhere in it closes it.
 */
export function OpenCard({
  id,
  editing,
  label,
  name,
  onName,
  nameProblem,
  sentence,
  findings,
  notes,
  moves,
  move,
  remove,
  bare,
  className,
  children,
}: {
  id: string;
  editing: Editing;
  label: string;
  name: string;
  onName: (name: string) => void;
  nameProblem: string | undefined;
  sentence?: string | undefined;
  findings: Finding[];
  notes?: ReactNode;
  moves: (-1 | 1)[];
  move: (delta: -1 | 1) => void;
  remove: (() => void) | undefined;
  bare?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if ((event.target as HTMLElement).closest('[aria-expanded="true"]')) return;
    event.preventDefault();
    editing.close(id);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in the card closes it.
    <div
      onKeyDown={onKeyDown}
      className={cn("flex flex-col gap-4", !bare && cn(cardClass, "p-3"), className)}
    >
      {sentence && <p className="font-medium">{sentence}</p>}
      <fieldset
        aria-label={label}
        className={cn("grid gap-4", bare ? "md:grid-cols-3" : "md:grid-cols-2")}
      >
        <TextField
          id={nameFieldId(id)}
          label="Name"
          value={name}
          onChange={(event) => onName(event.target.value)}
          problem={nameProblem}
        />
        {children}
      </fieldset>
      {(notes || findings.length > 0) && (
        <div className="flex flex-col gap-2 text-muted-foreground">
          {notes}
          {findings.map((f) => (
            <p key={f.code} className="text-pretty">
              {f.message}
            </p>
          ))}
        </div>
      )}
      {(moves.length > 0 || remove) && (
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
          {remove && (
            <Button variant="ghost" size="sm" touch onClick={remove} className="text-destructive">
              Remove
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A stage's heading in the stack, or a milestone's card at its end, opening in place into its name
 * and `fields`; a stage that holds no requirement, and any milestone, can be removed.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function PartCard<S extends Part>({
  section,
  id,
  editing,
  fields,
  heading,
}: {
  section: S;
  id: string;
  editing: Editing;
  fields: Fields<PartOf[S]>;
  /** A stage's heading's id, which its group is labelled by. */
  heading?: string;
}) {
  const { definition, change } = editing;
  const parts = (definition[section] ?? []) as PartOf[S][];
  const index = parts.findIndex((p) => p.id === id);
  const part = parts[index] as PartOf[S];
  const { moves, move } = movesOf(editing, id, (def, x, delta) => movePart(def, section, x, delta));
  const name = part.name || unnamed[section];
  const sentence = editing.sentenceOf(section, id);
  const closed = editing.openId !== id;
  const problems = editing.problems[section][index] ?? {};
  const update = (patch: Partial<PartOf[S]>) =>
    change((def) => updatePart(def, section, id, patch));
  const stage = section === "stages" ? (part as Stage) : undefined;
  const remove = stage?.requirements.length
    ? undefined
    : () => {
        change((def) => (stage ? removeStage(def, id) : removeMilestone(def, id)));
        const order = parts.map((p) => p.id);
        const last = stage && definition.milestones.length ? "add-stage" : "add-milestone";
        focusAfterRemoving(editing, order, id, last);
      };
  const body = !closed ? (
    <OpenCard
      id={id}
      editing={editing}
      label={name}
      name={part.name}
      onName={(value) => update({ name: value } as Partial<PartOf[S]>)}
      nameProblem={problems.name}
      sentence={stage ? undefined : sentence}
      findings={stage ? [] : editing.findings.filter((f) => f.milestoneIds?.includes(id))}
      notes={stage && <p>A requirement joins this stage by its own Stage field.</p>}
      moves={moves}
      move={move}
      remove={remove}
      bare={!!stage}
    >
      {fields(part, update, problems)}
    </OpenCard>
  ) : stage ? (
    sentence !== name && <p className="text-sm text-pretty text-muted-foreground">{sentence}</p>
  ) : (
    <ClosedCard id={id} editing={editing} move={move} className="flex gap-2 bg-muted/40">
      <FlagIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      {sentence}
    </ClosedCard>
  );
  if (!heading) return body;
  return (
    <div className={cn("flex flex-col", closed ? "gap-0.5" : "gap-2")}>
      <h2 id={heading} className="text-sm font-medium">
        {closed ? (
          <ClosedCard
            id={id}
            editing={editing}
            move={move}
            bare
            className="rounded-sm underline-offset-4 hover:underline max-md:py-3"
          >
            {name}
          </ClosedCard>
        ) : (
          name
        )}
      </h2>
      {body}
    </div>
  );
}
type PartOf = { stages: Stage; milestones: Milestone };

/** Focuses the card after `id` in `order` once it is gone, else the one before, else `fallback`. */
export function focusAfterRemoving(
  editing: Editing,
  order: string[],
  id: string,
  fallback: string,
) {
  const at = order.indexOf(id);
  const next = order[at + 1] ?? order[at - 1];
  editing.focusOn(next ? cardId(next) : fallback);
}

export function Select({
  id,
  label,
  hideLabel,
  problem,
  value,
  onChange,
  children,
  className,
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  problem?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Field data-invalid={problem ? true : undefined} className={className}>
      <FieldLabel htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        {label}
      </FieldLabel>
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

export function Check({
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

/** An outline button that adds a part to the draft. */
export const AddButton = ({
  children,
  ...props
}: { children: ReactNode } & ComponentProps<typeof Button>) => (
  <Button variant="outline" size="sm" touch className="self-start" {...props}>
    <PlusIcon aria-hidden />
    {children}
  </Button>
);

/** A stage's fields after its name, for its heading to open into: where it begins and completes. */
export const stageFields =
  ({ definition }: Editing): Fields<Stage> =>
  (stage, update, problems) => {
    const milestones = definition.milestones.map((m) => (
      <NativeSelectOption key={m.id} value={m.id}>
        {m.name || unnamed.milestones}
      </NativeSelectOption>
    ));
    return (
      <>
        <Select
          id={fieldId(stage.id, "enters")}
          label="Entered at"
          problem={problems.entersWhen}
          value={stage.entersWhen ?? ""}
          onChange={(entersWhen) => update({ entersWhen })}
        >
          <NativeSelectOption value="">The start</NativeSelectOption>
          {milestones}
        </Select>
        <Select
          id={fieldId(stage.id, "completes")}
          label="Completes at"
          problem={problems.completesAt}
          value={stage.completesAt}
          onChange={(completesAt) => update({ completesAt })}
        >
          {!stage.completesAt && (
            <NativeSelectOption value="">Choose a milestone</NativeSelectOption>
          )}
          {milestones}
        </Select>
      </>
    );
  };

/** A milestone's fields after its name, for its card to open into: what it requires, and its end. */
export const milestoneFields =
  ({ definition }: Editing): Fields<Milestone> =>
  (m, update, problems) => (
    <>
      <ReferencePicker
        id={fieldId(m.id, "requires")}
        label="Requires"
        problem={problems.requires}
        options={definition.requirements.map((r) => ({
          value: r.id,
          label: r.name || unnamed.requirements,
        }))}
        value={m.requires}
        onChange={(requires) => update({ requires })}
        className="md:col-span-2"
      />
      <Select
        id={fieldId(m.id, "final")}
        label="Ends the case"
        problem={problems.final}
        value={m.final ?? ""}
        onChange={(final) =>
          update({ final: final === "" ? undefined : (final as Milestone["final"]) })
        }
      >
        <NativeSelectOption value="">No</NativeSelectOption>
        <NativeSelectOption value="approved">As approved</NativeSelectOption>
        <NativeSelectOption value="closed">As closed</NativeSelectOption>
      </Select>
    </>
  );
