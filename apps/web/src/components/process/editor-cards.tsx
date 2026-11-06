import type { ProcessDefinition } from "@ofrecord/schemas";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { ClosedCard, OpenCard, StackedCard } from "@/components/card-stack";
import { Select } from "@/components/fields";
import { counted } from "@/lib/format";
import { impactTriggers, setImpact, setIntake } from "@/lib/process-draft";
import type { FormRow } from "@/lib/tables";
import { INTAKE_CARD, SETTINGS_CARD } from "./card-ids";
import { FormChecks } from "./check-stack";
import type { Editing } from "./part-card";
import { RemindersField } from "./reminders-field";
import { impactSummary, ProcessImpact } from "./requirement-settings";

/** "1 check", "2 checks". */
const checks = (n: number) => counted(n, "check");

/**
 * The intake as the first card of the stack (AU-7), as Flow Designer puts the trigger first:
 * closed, one line, "Starts from Purchase request form, with 1 check."; open, the form and its
 * checks, and any other form's checks the draft holds.
 */
export function IntakeCard({
  editing,
  forms,
  problem,
  unavailable,
}: {
  editing: Editing;
  forms: FormRow[];
  problem: string | undefined;
  unavailable: string | null | undefined;
}) {
  const { definition, openId } = editing;
  const form = forms.find((f) => f.slug === definition.intake);
  const held = (definition.forms ?? []).find((f) => f.form === definition.intake)?.checks ?? [];
  const summary = definition.intake
    ? `Starts from ${form?.name ?? definition.intake}${held.length ? `, with ${checks(held.length)}` : ""}.`
    : "Choose the form a case starts from.";
  return (
    <StackedCard
      isOpen={openId === INTAKE_CARD}
      closed={
        <ClosedCard id={INTAKE_CARD} stack={editing} aria-label={`Intake: ${summary}`}>
          <span className="font-medium">Intake</span>
          <span className="text-muted-foreground"> · {summary}</span>
          {problem && <span className="block text-destructive">{problem}</span>}
        </ClosedCard>
      }
    >
      <OpenIntake editing={editing} forms={forms} problem={problem} unavailable={unavailable} />
    </StackedCard>
  );
}

/** The intake's card open: the form a case starts from, and the checks on it. */
function OpenIntake({
  editing,
  forms,
  problem,
  unavailable,
}: {
  editing: Editing;
  forms: FormRow[];
  problem: string | undefined;
  unavailable: string | null | undefined;
}) {
  const { definition, change } = editing;
  const form = forms.find((f) => f.slug === definition.intake);
  return (
    <OpenCard id={INTAKE_CARD} stack={editing} label="Intake" name="Intake">
      <Select
        id="process-intake"
        label="Intake form"
        problem={problem}
        value={definition.intake}
        onChange={(intake) => change((def) => setIntake(def, intake))}
      >
        <NativeSelectOption value="">Choose a form</NativeSelectOption>
        {forms.map((f) => (
          <NativeSelectOption key={f.id} value={f.slug}>
            {f.name}
          </NativeSelectOption>
        ))}
        {definition.intake && !form && (
          <NativeSelectOption value={definition.intake}>{definition.intake}</NativeSelectOption>
        )}
      </Select>
      <div className="flex flex-col gap-2 md:col-span-2">
        <FormChecks editing={editing} forms={forms} unavailable={unavailable} />
      </div>
    </OpenCard>
  );
}

/** "Reminders: the organization's default", or set for this process, or none. */
const remindersSummary = (reminders: ProcessDefinition["reminders"]) =>
  !reminders
    ? "Reminders: the organization's default"
    : reminders.max === 0
      ? "Reminders: none"
      : "Reminders: set for this process";

/**
 * The process's own settings as the last card of the stack (AU-7): closed, "Reminders: the
 * organization's default · Its decisions are asked again on every change"; open, Reminders and When a case
 * changes, so neither sits above the steps.
 */
export function ProcessSettingsCard({
  editing,
  problems,
}: {
  editing: Editing;
  problems: Partial<Record<string, string>>;
}) {
  const { definition, change, openId } = editing;
  const summary = `${remindersSummary(definition.reminders)} · ${impactSummary(impactTriggers(definition.impact))}`;
  return (
    <StackedCard
      isOpen={openId === SETTINGS_CARD}
      closed={
        <ClosedCard id={SETTINGS_CARD} stack={editing} aria-label={`Process settings: ${summary}`}>
          <span className="font-medium">Process settings</span>
          <span className="text-muted-foreground"> · {summary}</span>
        </ClosedCard>
      }
    >
      <OpenCard id={SETTINGS_CARD} stack={editing} label="Process settings" name="Process settings">
        <div className="flex flex-col gap-4 md:col-span-2">
          <RemindersField definition={definition} change={change} problems={problems} />
          <ProcessImpact
            impact={definition.impact}
            onChange={(triggers) => change((def) => setImpact(def, triggers))}
          />
        </div>
      </OpenCard>
    </StackedCard>
  );
}

/**
 * The description as an editable line under the heading (AU-7), as Linear's project description
 * is: no box until it is focused, "Add a description" while empty, growing with its text.
 */
export function DescriptionLine({
  value,
  problem,
  onChange,
}: {
  value: string;
  problem: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor="process-description" className="sr-only">
        Description
      </label>
      <Textarea
        id="process-description"
        // Rows by its lines where the browser cannot size a field to its content (review N11).
        rows={Math.max(1, value.split("\n").length)}
        placeholder="Add a description"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? "process-description-problem" : undefined}
        className="-mx-1 min-h-0 resize-none border-transparent bg-transparent px-1 py-1 shadow-none field-sizing-content hover:border-input focus-visible:border-input dark:bg-transparent"
      />
      {problem && (
        <p id="process-description-problem" className="text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The intake form a process made from scratch came with (authoring A6), for its editor's first draft. */
    startIntake?: string;
  }
}

/**
 * A process just made from scratch opens its editor with its intake set and one step added, its
 * name focused (authoring A6), so the person types the first step at once: once, only while the
 * process has no version and nothing is drafted, and only when New process sent it here.
 */
export function useScratchStart(
  current: string | null,
  changed: boolean,
  start: (intake: string) => void,
) {
  const intake = useRouterState({ select: (s) => s.location.state.startIntake });
  const done = useRef(false);
  useEffect(() => {
    if (done.current || current || changed || !intake) return;
    done.current = true;
    start(intake);
  });
}

/**
 * What publishing does, said once under the heading (authoring A8): the first version is used by
 * new cases at once; a later one by new cases while open ones stay on theirs.
 */
export const publishLine = (current: string | null, base: number | undefined) =>
  current
    ? `New cases use version ${(base ?? 0) + 1}. Cases already open stay on their version.`
    : "Publishing makes version 1. New cases use it at once.";
