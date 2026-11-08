import type { CaseDetail, CaseRow } from "@ofrecord/schemas";
import type { Act } from "@/lib/case";
import type { Result } from "@/lib/command";
import { AddRequirement } from "./add-requirement";
import { CASE_ACTIONS, offeredCaseActs, useNewerVersion, type VersionRef } from "./case-actions";
import { REQUIREMENT_HEADING } from "./requirement-detail";
import {
  type LayerState,
  ReasonForm,
  RouteCommandLayer,
  useRouteCommand,
  useRouteLayer,
} from "./route-command";

/** The case's name, which takes focus once a case's form is applied. */
export const CASE_HEADING = "case-heading";
/** The case's name over an open requirement, where the case's column is not shown beside it. */
export const CASE_HEADING_OVER = "case-heading-over";

const caseActs = ["add", "close", "migrate", "reopen-case"] as const;

/**
 * The case's own forms, Add requirement, Close case, Reopen case, and Migrate, each in a dialog
 * over the page that `act` opens (docs/client/case-page.md, Changing a case's route), when the
 * engine offers it as the form's round begins; it stays while open, so a refusal that ends the
 * offer keeps its message. Escape, Back, and Cancel close it with focus on the case's menu; once
 * applied it closes, `onAnnounce` hears what changed, and focus goes to the case's name, or to the
 * requirement added.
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
  const newer = useNewerVersion(detail);
  const { held, key, layer, done } = useRouteLayer(act, caseActs, CASE_ACTIONS, detail.case.id);
  if (!held) return null;
  if (held === "add")
    return (
      <AddRequirement
        key={key}
        detail={detail}
        layer={layer}
        onDone={(lines) => {
          // The requirement added opens in place of the form's entry, its name focused.
          void done(REQUIREMENT_HEADING, false);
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
        void done([CASE_HEADING, CASE_HEADING_OVER]).then(() =>
          onAnnounce(held === "migrate" ? result.difference.sentences : result.evaluation.blockers),
        )
      }
    />
  );
}

/** Close case, Reopen case, or Migrate, when offered as the form's round begins. */
function CaseActForm({
  detail,
  act,
  newer,
  layer,
  onDone,
}: {
  detail: CaseDetail;
  act: Act;
  newer: VersionRef | undefined;
  layer: LayerState;
  onDone: (result: Result) => void;
}) {
  // Read from the case shown on every render: a form held from another case never sends its
  // version or its offer here (review M1).
  const offered = offeredCaseActs(detail, newer).find((i) => i.act === act);
  if (!offered) return null;
  switch (offered.act) {
    case "migrate":
      return newer ? (
        <MigrateForm
          row={detail.case}
          version={newer}
          label={offered.label}
          layer={layer}
          onDone={onDone}
        />
      ) : null;
    case "close":
      return (
        <ReasonForm
          row={detail.case}
          name="close-case"
          label={offered.label}
          layer={layer}
          onDone={onDone}
        />
      );
    case "reopen-case":
      return (
        <ReasonForm
          row={detail.case}
          name="reopen-case"
          label={offered.label}
          layer={layer}
          onDone={onDone}
        />
      );
    case "add":
      // Add requirement is its own form, held by `CaseCommand` before this one.
      return null;
    default: {
      const unhandled: never = offered.act;
      return unhandled;
    }
  }
}

/** Moving the case `row` to `version`, its confirmation asked for as the form opens. */
export function MigrateForm({
  row,
  version,
  label,
  layer,
  onDone,
}: {
  row: CaseRow;
  version: VersionRef;
  label: string;
  layer: LayerState;
  onDone: (result: Result) => void;
}) {
  const command = useRouteCommand("migrate-case", row, { process_version_id: version.id }, onDone);
  return <RouteCommandLayer label={label} command={command} {...layer} />;
}
