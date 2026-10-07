import type { CaseDetail, CaseRow } from "@ofrecord/schemas";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { type Act, closeAct } from "@/lib/case";
import type { Result } from "@/lib/command";
import { CASE_ACTIONS, offeredCaseActs, useNewerVersion, type VersionRef } from "./case-actions";
import { RouteCommandForm, useRouteCommand } from "./route-command";

/** The case's name, which takes focus once a case's form is applied. */
export const CASE_HEADING = "case-heading";

/**
 * Close case or Migrate, the form `act` opens under where the case stands, when the engine offers
 * it as the form opens; it stays while open, so a refusal that ends the offer keeps its message.
 * Once applied the form closes, `onDone` hears the answer, and focus goes to the case's name;
 * Cancel returns to the case's menu.
 */
export function CaseCommand({
  detail,
  act,
  onDone,
}: {
  detail: CaseDetail;
  act: Act;
  onDone: (result: Result) => void;
}) {
  const navigate = useNavigate();
  const [newer] = useState(useNewerVersion(detail));
  const [offered] = useState(() => offeredCaseActs(detail, newer).find((i) => i.act === act));
  if (!offered) return null;
  const done = async (result: Result) => {
    await closeAct(navigate, CASE_HEADING);
    onDone(result);
  };
  return offered.act === "migrate" && newer ? (
    <MigrateForm row={detail.case} version={newer} label={offered.label} onDone={done} />
  ) : (
    <CloseForm detail={detail} onDone={done} />
  );
}

interface FormProps {
  onDone: (result: Result) => void;
}

/** Closing the case: a reason, then the act, in the destructive colour. */
function CloseForm({ detail, onDone }: FormProps & { detail: CaseDetail }) {
  const [reason, setReason] = useState("");
  const command = useRouteCommand("close-case", detail.case, { reason }, onDone);
  return (
    <RouteCommandForm
      label="Close case"
      reason={{ value: reason, onChange: setReason, problem: command.missingReason }}
      command={command}
      returnTo={CASE_ACTIONS}
    />
  );
}

/** Moving the case `row` to `version`, its confirmation asked for as the form opens. */
export function MigrateForm({
  row,
  version,
  label,
  onDone,
  onCancel,
  returnTo = CASE_ACTIONS,
}: FormProps & {
  row: CaseRow;
  version: VersionRef;
  label: string;
  /** Where the form is not the address's, how it closes. */
  onCancel?: () => void;
  /** The id of the control that opens the form; the case's menu by default. */
  returnTo?: string;
}) {
  const command = useRouteCommand("migrate-case", row, { process_version_id: version.id }, onDone);
  return (
    <RouteCommandForm label={label} command={command} returnTo={returnTo} onCancel={onCancel} />
  );
}
