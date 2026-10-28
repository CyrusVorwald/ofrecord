import type { CaseDetail, CaseRow } from "@ofrecord/schemas";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { type Act, closeAct } from "@/lib/case";
import type { Result } from "@/lib/command";
import { AddRequirement } from "./add-requirement";
import {
  CASE_ACTIONS,
  offeredCaseActs,
  useHeldAct,
  useNewerVersion,
  type VersionRef,
} from "./case-actions";
import { REQUIREMENT_HEADING } from "./requirement-detail";
import { type LayerState, RouteCommandLayer, useRouteCommand } from "./route-command";

/** The case's name, which takes focus once a case's form is applied. */
export const CASE_HEADING = "case-heading";

const caseActs = ["add", "close", "migrate", "reopen-case"] as const;

/**
 * The case's own forms, Add requirement, Close case, Reopen case, and Migrate, each in a dialog
 * over the page that `act` opens (docs/client-architecture.md, Changing a case's route), when the
 * engine offers it as it opens; it stays while open, so a refusal that ends the offer keeps its
 * message. Escape, Back, and Cancel close it with focus on the case's menu; once applied it closes,
 * `onAnnounce` hears what changed, and focus goes to the case's name, or to the requirement added.
 */
export function CaseCommand({
  detail,
  act,
  onAnnounce,
}: {
  detail: CaseDetail;
  act: Act | undefined;
  onAnnounce: (lines: string[]) => void;
}) {
  const navigate = useNavigate();
  const newer = useNewerVersion(detail);
  const { held, key, open, next } = useHeldAct(act, caseActs);
  // The case's menu, unless an applied command moved focus on.
  const returnTo = useRef(CASE_ACTIONS);
  if (!held) return null;
  const layer: LayerState = {
    open,
    onOpenChange: (shown) => {
      if (shown) return;
      returnTo.current = CASE_ACTIONS;
      void closeAct(navigate);
    },
    onReset: next,
    finalFocus: () => document.getElementById(returnTo.current),
  };
  const done = async (lines: string[]) => {
    returnTo.current = CASE_HEADING;
    await closeAct(navigate, CASE_HEADING);
    next();
    onAnnounce(lines);
  };
  if (held === "add")
    return (
      <AddRequirement
        key={key}
        detail={detail}
        layer={layer}
        onDone={(lines) => {
          // The requirement added opens in place of the form's entry, its name focused.
          returnTo.current = REQUIREMENT_HEADING;
          next();
          onAnnounce(lines);
        }}
      />
    );
  return (
    <CaseActForm
      key={key}
      detail={detail}
      act={held}
      newer={newer}
      layer={layer}
      onDone={(result) =>
        void done(held === "migrate" ? result.difference.sentences : result.evaluation.blockers)
      }
    />
  );
}

/** Close case, Reopen case, or Migrate, when offered as the form opens. */
function CaseActForm({
  detail,
  act,
  newer: newest,
  layer,
  onDone,
}: {
  detail: CaseDetail;
  act: Act;
  newer: VersionRef | undefined;
  layer: LayerState;
  onDone: (result: Result) => void;
}) {
  const [newer] = useState(newest);
  const [offered] = useState(() => offeredCaseActs(detail, newer).find((i) => i.act === act));
  if (!offered) return null;
  if (offered.act === "migrate")
    return newer ? (
      <MigrateForm
        row={detail.case}
        version={newer}
        label={offered.label}
        layer={layer}
        onDone={onDone}
      />
    ) : null;
  return (
    <ReasonForm
      row={detail.case}
      name={offered.act === "reopen-case" ? "reopen-case" : "close-case"}
      label={offered.label}
      layer={layer}
      onDone={onDone}
    />
  );
}

interface FormProps {
  label: string;
  layer: LayerState;
  onDone: (result: Result) => void;
}

/** Closing or reopening the case: a reason, then the act, closing in the destructive colour. */
function ReasonForm({
  row,
  name,
  label,
  layer,
  onDone,
}: FormProps & { row: CaseRow; name: "close-case" | "reopen-case" }) {
  const [reason, setReason] = useState("");
  const command = useRouteCommand(name, row, { reason }, onDone);
  return (
    <RouteCommandLayer
      label={label}
      reason={{ value: reason, onChange: setReason, problem: command.missingReason }}
      command={command}
      {...layer}
    />
  );
}

/** Moving the case `row` to `version`, its confirmation asked for as the form opens. */
export function MigrateForm({
  row,
  version,
  label,
  layer,
  onDone,
}: FormProps & { row: CaseRow; version: VersionRef }) {
  const command = useRouteCommand("migrate-case", row, { process_version_id: version.id }, onDone);
  return <RouteCommandLayer label={label} command={command} {...layer} />;
}
