import type { Finding, Milestone, ProcessDefinition, Stage } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { FlagIcon } from "lucide-react";
import { type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";
import {
  type CardStack,
  type Change,
  ClosedCard,
  FindingsSlot,
  fieldId,
  movesOf,
  OpenCard,
  type OpenState,
  partActions,
  removeCard,
  StackedCard,
} from "@/components/card-stack";
import { ChipPicker } from "@/components/chip-picker";
import { Select, selectOptions } from "@/components/fields";
import { counted } from "@/lib/format";
import { marked, type Problem } from "@/lib/process-check";
import {
  conditionsHolding,
  movePart,
  type Part,
  type PartKind,
  removeMilestone,
  removeStage,
  updatePart,
} from "@/lib/process-draft";
import { HeldLines } from "./held-lines";
import { FindingsByLevel } from "./report";

/** What a part with no name is called where its name would show. */
export const unnamed: Record<PartKind, string> = {
  requirements: "Unnamed step",
  stages: "Unnamed stage",
  milestones: "Unnamed milestone",
};

/** What a part's card needs of the editor around it: the stack's, and the draft's. */
export interface Editing extends CardStack {
  projectId: string;
  objectId: string;
  processId: string;
  definition: ProcessDefinition;
  change: Change<ProcessDefinition>;
  /** Adds an empty requirement to a stage, or to none, and opens its card. */
  add: (stageId: string | null) => void;
  /** The part's sentence as the server last rendered it, or as its version saved it, else its name. */
  sentenceOf: (section: PartKind, id: string) => string;
  /** A 400's problems, where each shows. */
  problems: Problem[];
  findings: Finding[];
  /** The version the draft is edited from, whose Check ids a new Check does not take. */
  saved: ProcessDefinition | undefined;
  /** That version's id: a field that keeps a choice of its own starts again when it moves. */
  base: string | null;
  /** The Check card open, one at a time across the page's stacks of Checks, so the report can open one. */
  checkOpen: OpenState;
  /** Whether a part holds an id an earlier version gave a different part of its kind. */
  retired: (section: PartKind, id: string) => boolean;
  /** Gives a part an id no version held, everything that names it with it, its card kept open. */
  renew: (section: PartKind, id: string) => void;
  /** A requirement's outcomes as the server last said the engine offers them (AUT-X2). */
  offered: (id: string) => { name: string; effect: string; returns: string[] }[] | undefined;
  /** Each role's people a pool on it asks in the project now, as the last check said (AU-8). */
  holders: Record<string, string[]> | undefined;
}

/** A part's fields after its name, set through `update`, marked with a 400's `problems`. */
type Fields<P> = (
  part: P,
  update: (patch: Partial<P>) => void,
  problems: Record<string, string>,
) => ReactNode;

/**
 * The findings about a part after its `notes`, each `message` as the check answered it, by level,
 * then what `after` adds. In the side panel the findings lead the panel instead (`CardFindings`),
 * held there even while there are none, so one arriving moves nothing.
 */
export const partNotes = (findings: Finding[], notes?: ReactNode, after?: ReactNode) => (
  <>
    {notes}
    <CardFindings findings={findings} />
    {after}
  </>
);

const LEADS: Record<Finding["level"], string | undefined> = {
  blocking: "Blocks saving:",
  warning: undefined,
  ok: undefined,
};
const RANK: Record<Finding["level"], number> = { blocking: 0, warning: 1, ok: 2 };

/**
 * An open card's findings: at the top of the side panel that holds the card, above its fields, as
 * a peek leads with what is wrong, held to two lines (`HeldLines`, review R2-B1), the whole list a
 * press away in the rail's report; under its fields anywhere else (a step's check in it).
 */
function CardFindings({ findings }: { findings: Finding[] }) {
  const top = useContext(FindingsSlot);
  if (!top) return findings.length > 0 && <FindingsByLevel findings={findings} heading="p" />;
  const lines = [...findings]
    .sort((a, b) => RANK[a.level] - RANK[b.level])
    .map((f, i) => ({
      key: `${i}-${f.message}`,
      text: f.message,
      lead: LEADS[f.level],
      muted: f.level === "ok",
    }));
  return createPortal(
    <HeldLines title="Findings" lines={lines} empty="None." rest="in the rail's report" />,
    top,
  );
}

/** What removing a milestone did to the outcome conditions that held it, for its toast. */
const movedConditions = (n: number) =>
  n ? `moved ${counted(n, "condition")} to Closing the case` : undefined;

/**
 * Give it a new id, for a part whose id an earlier version gave a different part of its kind, which
 * verification refuses: the way out when Keep my changes bases the draft on a version that removed a
 * part the draft edited, since ids are never shown or typed. A stage's card shows no findings, so
 * it says why itself.
 */
export const renewOf = (editing: Editing, section: PartKind, id: string) =>
  editing.retired(section, id) && <RenewId section={section} id={id} editing={editing} />;

function RenewId({ section, id, editing }: { section: PartKind; id: string; editing: Editing }) {
  return (
    <div className="flex flex-col items-start gap-1">
      {section === "stages" && <p>An earlier version gave this id to a different stage.</p>}
      <Button
        id={fieldId(id, "renew")}
        variant="outline"
        size="sm"
        touch
        onClick={() => editing.renew(section, id)}
      >
        Give it a new id
      </Button>
    </div>
  );
}

/** A closed card's mark: each problem a save named in it, as a form's closed field card says them. */
export const Marks = ({ problems }: { problems: Problem[] }) =>
  problems.map((p, i) => (
    <span
      // biome-ignore lint/suspicious/noArrayIndexKey: a save's problems in their order, two of which may read alike
      key={i}
      className="block basis-full text-destructive"
    >
      {p.message}
    </span>
  ));

/**
 * A stage's heading in the stack, or a milestone's card at its end, opening into its name and
 * `fields` in the editor's side panel while its row stays; a stage that holds no requirement, and
 * any milestone, can be removed.
 */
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
  const parts = definition[section] ?? [];
  const part = parts.find((p) => p.id === id) as PartOf[S];
  const name = part.name || unnamed[section];
  const { moves, move } = movesOf(
    editing,
    id,
    (def, x, delta) => movePart(def, section, x, delta),
    name,
  );
  const sentence = editing.sentenceOf(section, id);
  const closed = editing.openId !== id;
  const problems = marked(editing.problems, { section, id });
  const update = (patch: Partial<PartOf[S]>) =>
    change((def) => updatePart(def, section, id, patch));
  const stage = section === "stages" ? (part as Stage) : undefined;
  const remove = stage?.requirements.length
    ? undefined
    : () =>
        removeCard(
          editing,
          {
            id,
            name,
            order: parts.map((p) => p.id),
            fallback: stage && definition.milestones.length ? "add-stage" : "add-milestone",
            also: stage ? undefined : movedConditions(conditionsHolding(definition, id)),
          },
          (def) => (stage ? removeStage(def, id) : removeMilestone(def, id)),
        );
  const open = (
    <OpenCard
      id={id}
      stack={editing}
      label={name}
      name={part.name}
      onName={(value) => change((def) => updatePart(def, section, id, { name: value }))}
      nameProblem={problems.name}
      sentence={stage ? undefined : sentence}
      notes={partNotes(
        stage ? [] : editing.findings.filter((f) => f.milestoneIds?.includes(id)),
        stage && <p>A step joins this stage by its own Stage field.</p>,
        renewOf(editing, section, id),
      )}
      actions={partActions(id, moves, move, remove)}
      bare={!!stage}
    >
      {fields(part, update, problems)}
    </OpenCard>
  );
  if (!stage)
    return (
      <StackedCard
        isOpen={!closed}
        closed={
          <ClosedCard id={id} stack={editing} move={move} className="flex gap-2 bg-muted/40">
            <FlagIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            {sentence}
          </ClosedCard>
        }
      >
        {open}
      </StackedCard>
    );
  // A stage's heading opens it; with a side panel the heading and its sentence stay put.
  const line = sentence !== name && (
    <p className="text-sm text-pretty text-muted-foreground">{sentence}</p>
  );
  const head = (named: ReactNode) =>
    heading ? (
      <h2 id={heading} className="text-sm font-medium">
        {named}
      </h2>
    ) : (
      named
    );
  const closedHead = head(
    <ClosedCard
      id={id}
      stack={editing}
      move={move}
      bare
      className="rounded-sm underline-offset-4 hover:underline pointer-coarse:py-3"
    >
      {name}
    </ClosedCard>,
  );
  return (
    <StackedCard
      isOpen={!closed}
      closed={
        <div className="flex flex-col gap-0.5">
          {closedHead}
          {line}
        </div>
      }
      inPlace={
        <div className="flex flex-col gap-2">
          {head(name)}
          {open}
        </div>
      }
    >
      {open}
    </StackedCard>
  );
}
type PartOf = { [K in Part]: NonNullable<ProcessDefinition[K]>[number] };

/** A stage's fields after its name, for its heading to open into: where it begins and completes. */
export const stageFields =
  ({ definition }: Editing): Fields<Stage> =>
  (stage, update, problems) => {
    const milestones = selectOptions(
      definition.milestones.map((m) => [m.id, m.name || unnamed.milestones]),
    );
    return (
      <>
        <Select
          id={fieldId(stage.id, "entersWhen")}
          label="Entered at"
          problem={problems.entersWhen}
          value={stage.entersWhen ?? ""}
          onChange={(entersWhen) => update({ entersWhen })}
        >
          <NativeSelectOption value="">The start</NativeSelectOption>
          {milestones}
        </Select>
        <Select
          id={fieldId(stage.id, "completesAt")}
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
      <ChipPicker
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
        onChange={(final) => update({ final: final as Milestone["final"] })}
      >
        <NativeSelectOption value="">No</NativeSelectOption>
        <NativeSelectOption value="approved">As approved</NativeSelectOption>
        <NativeSelectOption value="closed">As closed</NativeSelectOption>
      </Select>
    </>
  );
