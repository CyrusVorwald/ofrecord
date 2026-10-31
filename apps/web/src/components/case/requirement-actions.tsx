import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { useId, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { ReferencePicker } from "@/components/process/reference-picker";
import { RadioChoice } from "@/components/radio-choice";
import type { Act } from "@/lib/case";
import { useActorNames } from "@/lib/tables";
import { useActActions } from "./case-actions";
import {
  type LayerState,
  ReasonForm,
  type RouteCommand,
  RouteCommandLayer,
  useRouteCommand,
  useRouteLayer,
} from "./route-command";

const MENU = "requirement-actions";

/** A requirement's forms, in the menu's order, with the command each sends and the palette's `phrase`. */
const items = [
  { act: "reassign", label: "Reassign", command: "reassign" },
  { act: "waive", label: "Waive", command: "waive-requirement" },
  { act: "override", label: "Override veto", phrase: "Override veto on", command: "override-veto" },
  { act: "reopen", label: "Reopen", command: "reopen-requirement" },
  { act: "remove", label: "Remove", command: "remove-requirement" },
] as const satisfies { act: Act; label: string; phrase?: string; command: RouteCommand }[];

/** The forms the engine offers the reader on this requirement. */
export const offeredActs = (detail: CaseDetail, requirementId: string) =>
  items.filter((item) =>
    detail.evaluation.actions.some(
      (a) => a.command === item.command && a.requirementId === requirementId,
    ),
  );

/** The requirement's commands, behind one control on its heading, shown when any is offered. */
export function RequirementMenu({
  detail,
  requirement,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
}) {
  const actions = useActActions(offeredActs(detail, requirement.id), requirement.id);
  return actions.length ? (
    <ActionsMenu id={MENU} label={`Actions for ${requirement.name}`} actions={actions} />
  ) : null;
}

/** The requirement's "..." control, which Reassign opens beside and every form returns focus to. */
const menuAnchor = {
  get current() {
    return document.getElementById(MENU);
  },
};

/**
 * The form `act` opens on the requirement, when the engine offers it as the form's round begins:
 * Reassign in a popover on the requirement's "..." control, the others in a dialog over the page
 * (docs/client-architecture.md, Changing a case's route). It stays mounted while closed, so
 * Escape and Back keep what was typed, and while open, so a conflict or refusal that ends the offer
 * keeps its message. Once the command is applied it closes and `onDone` hears the case as it now
 * stands; Escape, Back, and Cancel return focus to the menu.
 */
export function RequirementCommand({
  detail,
  requirement,
  act,
  onDone,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  act: Act | undefined;
  onDone: (result: CaseDetail) => void;
}) {
  const { held, key, layer, done } = useRouteLayer(
    act,
    ACTS,
    MENU,
    `${detail.case.id}:${requirement.id}`,
  );
  if (!held) return null;
  return (
    <RequirementForm
      key={key}
      act={held}
      detail={detail}
      requirement={requirement}
      layer={layer}
      onDone={(result) => {
        // `onDone` moves focus to the requirement's name once the case reads as it now stands.
        void done(null);
        onDone(result);
      }}
    />
  );
}

const ACTS = items.map((i) => i.act);

interface FormProps {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  layer: LayerState;
  onDone: (result: CaseDetail) => void;
}

/** The round's form, when the engine offers its act as the round begins. */
function RequirementForm({ act, ...props }: FormProps & { act: Act }) {
  const [item] = useState(() =>
    offeredActs(props.detail, props.requirement.id).find((i) => i.act === act),
  );
  if (!item) return null;
  if (item.command === "reassign") return <ReassignForm {...props} />;
  return (
    <ReasonForm
      name={item.command}
      row={props.detail.case}
      requirementId={props.requirement.id}
      label={item.label}
      layer={props.layer}
      onDone={props.onDone}
    />
  );
}

/**
 * Who is asked: whoever the process's assignment asks, or some of the people eligible, at first
 * those a reassignment in force names. It is sent once something changed and someone is asked,
 * and its confirmation is asked for on open and on each change.
 */
function ReassignForm({ detail, requirement, layer, onDone }: FormProps) {
  const id = useId();
  const nameOf = useActorNames();
  // A pool's assignment names no one; one that names people, as a reassignment does, is in force.
  const [named] = useState(() => {
    const rows = detail.assignments.filter((a) => a.requirement_id === requirement.id);
    return rows.length && rows.every((a) => a.assignee_actor_id) ? requirement.waitingOn : null;
  });
  const [some, setSome] = useState(named !== null);
  const [people, setPeople] = useState(requirement.waitingOn);
  const chosen = some ? people : null;
  const command = useRouteCommand(
    "reassign",
    detail.case,
    { requirement_id: requirement.id, assignee_actor_ids: chosen },
    onDone,
  );
  const choice = (value: boolean, label: string) => (
    <RadioChoice
      id={`${id}-${value}`}
      name={`${id}-who`}
      label={label}
      checked={some === value}
      onChange={() => setSome(value)}
    />
  );
  return (
    <RouteCommandLayer
      label="Reassign"
      layer={{ kind: "anchored", anchor: menuAnchor }}
      fields={
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 text-sm font-medium">Who is asked</legend>
          {choice(true, "These people")}
          {choice(false, "Whoever the process asks")}
          {/* After both choices, so choosing "These people" moves neither (ST-1). */}
          {some && (
            <ReferencePicker
              id={`${id}-people`}
              label="People"
              labelHidden
              options={requirement.eligible.map((p) => ({ value: p, label: nameOf(p) ?? p }))}
              value={people}
              onChange={setPeople}
            />
          )}
        </fieldset>
      }
      command={command}
      disabled={JSON.stringify(chosen) === JSON.stringify(named) || chosen?.length === 0}
      {...layer}
    />
  );
}
