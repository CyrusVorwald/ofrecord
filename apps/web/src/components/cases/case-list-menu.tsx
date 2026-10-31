import { LIST_EXPORT_MAX_PICKED, LIST_EXPORT_SYNC_ROWS } from "@ofrecord/schemas/limits";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useId, useRef, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { afterLayerCloses } from "@/components/form-dialog";
import { type LeadSection, ListMenu, type ListMenuItem } from "@/components/list-menu";
import type { Input as OperationInput } from "@/lib/api";
import { inputOfInstant, instantOfInput } from "@/lib/format";
import { deliverExport } from "@/lib/list-export";
import { watchPackage } from "@/lib/package-toast";
import { mayExport, mayRun, useSession } from "@/lib/session";
import { useWrite } from "@/lib/writes";

type ListInput = Omit<OperationInput<"list-cases">, "cursor">;

/** The most cases one audit package covers, as `generate-cases-audit-package` takes them. */
const PACKAGE_MOST = 100;
type PackageFilter = OperationInput<"generate-cases-audit-package">["filter"];

/** The list's own read as its export takes it: the same filters, search, instant, order and columns. */
function caseExportInput(input: ListInput, listName: string): OperationInput<"export-cases"> {
  const { limit: _paged, ...list } = input;
  return { ...list, list_name: listName };
}

/**
 * The selection bar's export of the cases picked, absent where the reader's role may not export
 * (owner, 27 October).
 */
export function usePermittedCaseExport(projectId: string, input: ListInput, listName: string) {
  const exportCases = useCaseExport(input, listName);
  return mayRun(useSession(), "export-cases", projectId) ? exportCases : undefined;
}

/**
 * The case list's export, of the whole list or of the cases picked, as the menu and the selection
 * bar both ask for it (second review N9): saved at once when short, else followed in a toast.
 */
function useCaseExport(input: ListInput, listName: string) {
  const queryClient = useQueryClient();
  const exportCases = useWrite("export-cases", { invalidates: [] });
  return (picked: readonly string[] = []) =>
    exportCases
      .mutateAsync({
        ...caseExportInput(input, listName),
        ...(picked.length ? { case_ids: [...picked] } : {}),
      })
      .then(deliverExport(queryClient, { one: "case", many: "cases" }));
}

/**
 * Why a selection cannot be exported: past what one request carries, the contract's own sentence,
 * shown before the press rather than as the request's refusal (re-check R3-N2).
 */
export const pickedExportRefused = (n: number) =>
  n > LIST_EXPORT_MAX_PICKED
    ? `Pick at most ${LIST_EXPORT_MAX_PICKED.toLocaleString("en-US")} cases to export, or export the whole list.`
    : undefined;

/** What exporting a selection says past the threshold: it is built in the background. */
export const pickedExportDetail = (n: number) =>
  n > LIST_EXPORT_SYNC_ROWS
    ? `More than ${LIST_EXPORT_SYNC_ROWS.toLocaleString("en-US")} cases are built in the background; you are told when the file is ready.`
    : undefined;

/**
 * The case list's menu (wave 7, RL-1, RL-12, and the walkthrough's 3.3): Export CSV of the list as
 * shown; the audit package of these cases, for whoever may generate one, followed in a toast; and
 * the list as of a date, a field beside the menu, which sets `as_of` in the address.
 */
export function CaseListMenu({
  projectId,
  input,
  listName,
  packageFilter,
  asOf,
  onAsOf,
  total,
  picked = [],
  lead,
}: {
  projectId: string;
  input: ListInput;
  /** The View's name, which names the file. */
  listName: string;
  /** The list's filter and search as a package takes them; absent while it shows every case. */
  packageFilter: PackageFilter;
  asOf: string | undefined;
  onAsOf: (asOf: string | undefined) => void;
  /** How many cases the list holds, which says when a package of them is past its limit. */
  total?: number | undefined;
  /** The cases picked, which Export CSV exports in place of the whole list, as Linear's does. */
  picked?: readonly string[];
  /** On a phone, the current View's acts, first (review S9). */
  lead?: LeadSection | undefined;
}) {
  const session = useSession();
  const queryClient = useQueryClient();
  const exportCases = useCaseExport(input, listName);
  const generate = useWrite("generate-cases-audit-package", { invalidates: [] });
  const trigger = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const exportItem: ListMenuItem = {
    id: "export-cases",
    label: picked.length
      ? `Export ${picked.length === 1 ? "1 case" : `${picked.length.toLocaleString("en-US")} cases`} as CSV`
      : "Export CSV",
    paletteLabel: picked.length ? "Export the cases picked as CSV" : "Export cases as CSV",
    keywords: ["csv", "spreadsheet", "download"],
    detail: pickedExportDetail(picked.length),
    disabledReason: pickedExportRefused(picked.length),
    pending: "Exporting…",
    sends: true,
    run: () => exportCases(picked),
  };
  const items: ListMenuItem[] = [
    // Absent for a role an administrator kept export from (owner, 27 October).
    ...(mayRun(session, "export-cases", projectId) ? [exportItem] : []),
    // A package of the list is a bulk export: it needs export too (review S1).
    ...(packageFilter &&
    mayRun(session, "generate-cases-audit-package", projectId) &&
    mayExport(session, projectId)
      ? [
          {
            id: "cases-audit-package",
            label: "Audit package for these cases",
            paletteLabel: "Audit package for these cases",
            keywords: ["evidence", "auditor", "export"],
            pending: "Asking…",
            sends: true,
            // A package covers at most 100 cases, which the server would refuse (review N5).
            disabledReason:
              total !== undefined && total > PACKAGE_MOST
                ? `A package covers at most ${PACKAGE_MOST} cases. Narrow the filter to fewer.`
                : undefined,
            run: () =>
              generate
                .mutateAsync({ project_id: projectId, filter: packageFilter })
                .then((row) => watchPackage(queryClient, row)),
          },
        ]
      : []),
    {
      id: "list-as-of",
      label: "See this list as of a date…",
      paletteLabel: "See the case list as of a date",
      keywords: ["as of", "history", "then"],
      opens: true,
      run: () => setAsking(true),
    },
  ];
  return (
    <>
      <ListMenu
        label="Case list actions"
        group="Cases"
        items={items}
        triggerRef={trigger}
        lead={lead}
      />
      <AsOfForm
        open={asking}
        onOpenChange={setAsking}
        anchor={trigger}
        asOf={asOf}
        onAsOf={onAsOf}
      />
    </>
  );
}

/** The instant a list is read at, as a date and time field holds it, in the zone times are shown in. */
const localOf = (iso: string | undefined) => (iso ? inputOfInstant(iso) : "");

/**
 * "See this list as of a date": one date and time, in the reader's zone, beside the menu that
 * asked for it (CT-2). Show sets it; the list says what it shows and offers Back to now, as it did.
 */
function AsOfForm({
  open,
  onOpenChange,
  anchor,
  asOf,
  onAsOf,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: RefObject<HTMLButtonElement | null>;
  asOf: string | undefined;
  onAsOf: (asOf: string | undefined) => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  return (
    <AnchoredForm
      open={open}
      onOpenChange={onOpenChange}
      anchor={anchor}
      title="See this list as of a date"
      description="The cases as they stood then: their states, steps and values."
      act="Show"
      pending={false}
      // On a phone Back closes it; Show moves the address once its entry is gone (R2-N4).
      backCloses
      form={{
        handleSubmit: () => {
          const value = field.current?.value;
          // Read in the zone the field shows (review R2-S5).
          const at = value ? instantOfInput(value)?.toISOString() : undefined;
          onOpenChange(false);
          afterLayerCloses(() => onAsOf(at));
        },
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>Date and time</FieldLabel>
        <Input
          ref={field}
          id={id}
          type="datetime-local"
          defaultValue={localOf(asOf)}
          max={localOf(new Date().toISOString())}
          className="max-md:h-11"
        />
      </Field>
    </AnchoredForm>
  );
}
