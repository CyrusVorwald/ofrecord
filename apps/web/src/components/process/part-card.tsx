import type { Finding, Milestone, ProcessDefinition, Stage } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { cn } from "@ofrecord/ui/lib/utils";
import { FlagIcon, PlusIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { type CardStack, ClosedCard, cardId, fieldId, OpenCard } from "@/components/card-stack";
import { Select } from "@/components/settings/fields";
import type { Problems } from "@/lib/process-check";
import { movePart, type Part, removeMilestone, removeStage, updatePart } from "@/lib/process-draft";
import { ReferencePicker } from "./reference-picker";

type Definition = ProcessDefinition;
export type Section = "requirements" | Part;
/** What a part with no name is called where its name would show. */
export const unnamed: Record<Section, string> = {
  requirements: "Unnamed requirement",
  stages: "Unnamed stage",
  milestones: "Unnamed milestone",
};

/** What a part's card needs of the editor around it: the stack's, and the draft's. */
export interface Editing extends CardStack {
  projectId: string;
  objectId: string;
  processId: string;
  definition: Definition;
  change: (edit: (def: Definition) => Definition) => void;
  /** Adds an empty requirement to a stage, or to none, and opens its card. */
  add: (stageId: string | null) => void;
  /** The part's sentence as the server last rendered it, or as its version saved it, else its name. */
  sentenceOf: (section: Section, id: string) => string;
  /** A 400's problems by part index and field. */
  problems: Problems;
  findings: Finding[];
}

/** A part's fields after its name, set through `update`, marked with a 400's `problems`. */
export type Fields<P> = (
  part: P,
  update: (patch: Partial<P>) => void,
  problems: Record<string, string>,
) => ReactNode;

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

/** The findings about a part after its `notes`, each `message` as the check answered it. */
export const partNotes = (findings: Finding[], notes?: ReactNode) =>
  (notes || findings.length > 0) && (
    <>
      {notes}
      {findings.map((f) => (
        <p key={f.code} className="text-pretty">
          {f.message}
        </p>
      ))}
    </>
  );

/** Move up and Move down, shown only where there is one, then Remove when `remove` is given. */
export const partActions = (
  id: string,
  moves: (-1 | 1)[],
  move: (delta: -1 | 1) => void,
  remove: (() => void) | undefined,
) =>
  (moves.length > 0 || remove) && (
    <>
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
    </>
  );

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
      stack={editing}
      label={name}
      name={part.name}
      onName={(value) => update({ name: value } as Partial<PartOf[S]>)}
      nameProblem={problems.name}
      sentence={stage ? undefined : sentence}
      notes={partNotes(
        stage ? [] : editing.findings.filter((f) => f.milestoneIds?.includes(id)),
        stage && <p>A requirement joins this stage by its own Stage field.</p>,
      )}
      actions={partActions(id, moves, move, remove)}
      bare={!!stage}
    >
      {fields(part, update, problems)}
    </OpenCard>
  ) : stage ? (
    sentence !== name && <p className="text-sm text-pretty text-muted-foreground">{sentence}</p>
  ) : (
    <ClosedCard id={id} stack={editing} move={move} className="flex gap-2 bg-muted/40">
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
            stack={editing}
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
