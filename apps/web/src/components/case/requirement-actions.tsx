import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { useNavigate } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { ReferencePicker } from "@/components/process/reference-picker";
import { RadioChoice } from "@/components/radio-choice";
import { type Act, closeAct } from "@/lib/case";
import { useActorNames } from "@/lib/tables";
import { useActActions, useHeldAct } from "./case-actions";
import {
  type LayerState,
  type RouteCommand,
  RouteCommandLayer,
  useRouteCommand,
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
type Item = (typeof items)[number];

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
 * The form `act` opens on the requirement, when the engine offers it as the form opens: Reassign in
 * a popover on the requirement's "..." control, the others in a dialog over the page
 * (docs/client-architecture.md, Changing a case's route). It stays while open, so a conflict or
 * refusal that ends the offer keeps its message and what was typed; Escape and Back keep it too.
 * Once the command is applied it closes and `onDone` hears the case as it now stands; Escape,
 * Back, and Cancel return focus to the menu.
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
  const navigate = useNavigate();
  const { held, key, open, next } = useHeldAct(act, ACTS);
  // The menu, unless an applied command moved focus on, as `onDone` does.
  const returnTo = useRef<string | null>(MENU);
  const [item] = useState(() => offeredActs(detail, requirement.id));
  const offered = item.find((i) => i.act === held);
  if (!offered) return null;
  const layer: LayerState = {
    open,
    onOpenChange: (shown) => {
      if (shown) return;
      returnTo.current = MENU;
      void closeAct(navigate);
    },
    onReset: next,
    finalFocus: () => (returnTo.current ? document.getElementById(returnTo.current) : false),
  };
  const done = async (result: CaseDetail) => {
    returnTo.current = null;
    await closeAct(navigate);
    next();
    onDone(result);
  };
  return offered.command === "reassign" ? (
    <ReassignForm key={key} detail={detail} requirement={requirement} layer={layer} onDone={done} />
  ) : (
    <ReasonForm
      key={key}
      item={offered}
      detail={detail}
      requirement={requirement}
      layer={layer}
      onDone={done}
    />
  );
}

const ACTS = items.map((i) => i.act);

interface FormProps {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  layer: LayerState;
  onDone: (result: CaseDetail) => Promise<void>;
}

/** Waive, override a veto, reopen, or remove: a reason, then the act. */
function ReasonForm({
  item,
  detail,
  requirement,
  layer,
  onDone,
}: FormProps & { item: Exclude<Item, { act: "reassign" }> }) {
  const [reason, setReason] = useState("");
  const command = useRouteCommand(
    item.command,
    detail.case,
    { requirement_id: requirement.id, reason },
    onDone,
  );
  return (
    <RouteCommandLayer
      label={item.label}
      reason={{ value: reason, onChange: setReason, problem: command.missingReason }}
      command={command}
      {...layer}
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
          {some && (
            <ReferencePicker
              id={`${id}-people`}
              label="People"
              labelHidden
              options={requirement.eligible.map((p) => ({ value: p, label: nameOf(p) ?? p }))}
              value={people}
              onChange={setPeople}
              className="pl-6"
            />
          )}
          {choice(false, "Whoever the process asks")}
        </fieldset>
      }
      command={command}
      disabled={JSON.stringify(chosen) === JSON.stringify(named) || chosen?.length === 0}
      {...layer}
    />
  );
}
