import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { ReferencePicker } from "@/components/process/reference-picker";
import { type Act, closeAct } from "@/lib/case";
import { useActorNames } from "@/lib/tables";
import { ActMenu } from "./case-actions";
import { type RouteCommand, RouteCommandForm, useRouteCommand } from "./route-command";

const MENU = "requirement-actions";

/** A requirement's forms, in the menu's order, each with the command it sends. */
const items = [
  { act: "reassign", label: "Reassign", command: "reassign" },
  { act: "waive", label: "Waive", command: "waive-requirement" },
  { act: "reopen", label: "Reopen", command: "reopen-requirement" },
  { act: "remove", label: "Remove", command: "remove-requirement" },
] as const satisfies { act: Act; label: string; command: RouteCommand }[];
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
  const offered = offeredActs(detail, requirement.id);
  return offered.length ? (
    <ActMenu
      id={MENU}
      label={`Actions for ${requirement.name}`}
      items={offered}
      requirementId={requirement.id}
    />
  ) : null;
}

/**
 * The form `act` opens on the requirement, when the engine offers it as the form opens; it stays
 * while open, so a conflict or refusal that ends the offer keeps its message and what was typed.
 * Once the command is applied the form closes and `onDone` hears the case as it now stands;
 * Cancel returns to the menu.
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
  const [item] = useState(() => offeredActs(detail, requirement.id).find((i) => i.act === act));
  if (!item) return null;
  const done = async (result: CaseDetail) => {
    await closeAct(navigate);
    onDone(result);
  };
  const cancel = () => void closeAct(navigate, MENU);
  return item.command === "reassign" ? (
    <ReassignForm detail={detail} requirement={requirement} onDone={done} onCancel={cancel} />
  ) : (
    <ReasonForm
      item={item}
      detail={detail}
      requirement={requirement}
      onDone={done}
      onCancel={cancel}
    />
  );
}

interface FormProps {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  onDone: (result: CaseDetail) => Promise<void>;
  onCancel: () => void;
}

/** Waive, reopen, or remove: a reason, then the act. */
function ReasonForm({
  item,
  detail,
  requirement,
  onDone,
  onCancel,
}: FormProps & { item: Exclude<Item, { act: "reassign" }> }) {
  const [reason, setReason] = useState("");
  const command = useRouteCommand(
    item.command,
    detail.case,
    { requirement_id: requirement.id, reason },
    onDone,
  );
  return (
    <RouteCommandForm
      label={item.label}
      reason={{ value: reason, onChange: setReason, problem: command.missingReason }}
      command={command}
      onCancel={onCancel}
    />
  );
}

/**
 * Who is asked: whoever the process's assignment asks, or some of the people eligible, at first
 * those a reassignment in force names. It is sent once something changed and someone is asked,
 * and its confirmation is asked for on open and on each change.
 */
function ReassignForm({ detail, requirement, onDone, onCancel }: FormProps) {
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
    <Field orientation="horizontal">
      <input
        type="radio"
        id={`${id}-${value}`}
        name={`${id}-who`}
        checked={some === value}
        onChange={() => setSome(value)}
        className="size-4 accent-primary max-md:size-5"
      />
      <FieldLabel htmlFor={`${id}-${value}`} className="font-normal max-md:min-h-11">
        {label}
      </FieldLabel>
    </Field>
  );
  return (
    <RouteCommandForm
      label="Reassign"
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
      onCancel={onCancel}
    />
  );
}
