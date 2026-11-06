import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { type ReactElement, useId, useRef, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { problemAt } from "@/components/fields";
import { rechecksLine, useValuesWrite } from "@/components/records/value-edits";
import { ValueControl } from "@/components/value-control";
import { useCommand } from "@/lib/command";
import { formValues, type ValueField } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { sameValue } from "@/lib/same-value";
import { beyondField, useCaseRecord, useFactPreview } from "./case-facts";

/**
 * "Change Vendor" under a Return's ask (wave 7, CMP-2; final review B1): the one field the ask is
 * about, in a popover on the button, a sheet on a phone titled by the ask, with its own Save and
 * Cancel, as Linear's property popovers are. It needs the value drawn nowhere else, so an empty
 * value, the one that names the case, and one past the heading's facts are changed the same way,
 * and it never opens the page's Save bar: a value of the case's own is `set-fact`, sent once its
 * dry run's line shows; a value of its Record's is one `update-record` of that value alone, with
 * `expected` and Undo, the line saying what saving re-checks. Focus returns to the button.
 */
export function ChangeAsked({
  detail,
  field,
  ofRecord,
  sentence,
  id,
}: {
  detail: CaseDetail;
  field: ValueField;
  ofRecord: boolean;
  /** The ask's sentence, the sheet's title on a phone. */
  sentence: string;
  id: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = (
    <Button id={id} variant="outline" size="sm" touch className="w-fit">
      Change {field.label}
    </Button>
  );
  const props = {
    detail,
    field,
    open,
    trigger,
    sentence,
    onOpenChange: setOpen,
  };
  return ofRecord ? <RecordValue {...props} /> : <CaseValue {...props} />;
}

interface LayerProps {
  detail: CaseDetail;
  field: ValueField;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
  sentence: string;
}

/** The field's value as the form holds it now, read from its controls. */
function useHeldValue(field: ValueField, initial: unknown) {
  const [value, setValue] = useState<unknown>(initial ?? null);
  const fieldsRef = useRef<HTMLDivElement>(null);
  // What the controls hold now: read as they change, and again at Save, so a control that says
  // nothing as it changes is still sent as it stands.
  const now = () => {
    const form = fieldsRef.current?.closest("form");
    return form ? (formValues([field], new FormData(form))[field.slug] ?? null) : value;
  };
  return {
    value,
    read: () => setValue(now()),
    now,
    fieldsRef,
    /** Back to the value as it is, as the layer closes: the next opening starts from it. */
    reset: () => setValue(initial ?? null),
  };
}

/** A value of the case's own: `set-fact`, a command, never sent before its line shows. */
function CaseValue({ detail, field, open, onOpenChange: change, trigger, sentence }: LayerProps) {
  const { case: row } = detail;
  const sending = useCommand("set-fact", { projectId: row.project_id, caseId: row.id });
  const held = useHeldValue(field, detail.values[field.slug]);
  const onOpenChange = (next: boolean) => {
    if (!next) held.reset();
    change(next);
  };
  const preview = useFactPreview(detail, field, held.value, sending.isPending);
  const line = preview.changed ? preview.said : "Change the value to see what it does.";
  return (
    <FieldForm
      {...{ open, onOpenChange, trigger, sentence, field, held }}
      pending={sending.isPending}
      checking={preview.changed && !preview.said}
      error={beyondField(sending.error) ?? preview.refused}
      value={detail.values[field.slug]}
      problem={problemAt(sending.error ?? preview.previewError, "value")}
      line={line ?? "Checking what it does…"}
      onSave={async () => {
        if (!preview.changed) return onOpenChange(false);
        // A command is sent only once what it does was shown for this value (EF-1; review B1).
        if (!preview.said || !preview.current) return preview.ask(held.now());
        const done = await sending.send(
          { attribute: field.slug, value: held.now() },
          { expectedVersion: row.version },
        );
        if (done) onOpenChange(false);
      }}
    />
  );
}

/** A value of the case's Record: that value alone, in one `update-record`. */
function RecordValue({ detail, field, open, onOpenChange: change, trigger, sentence }: LayerProps) {
  const [record, rechecks] = useCaseRecord(detail, true);
  const write = useValuesWrite(record, detail.title, [field], [keys.case(detail.case.id)]);
  const held = useHeldValue(field, detail.values[field.slug]);
  const onOpenChange = (next: boolean) => {
    if (!next) held.reset();
    change(next);
  };
  const was = detail.values[field.slug] ?? null;
  const problem = problemAt(write.error, `values.${field.slug}`);
  return (
    <FieldForm
      {...{ open, onOpenChange, trigger, sentence, field, held }}
      pending={write.pending}
      error={problem ? null : write.error}
      value={was}
      problem={problem}
      line={rechecksLine(rechecks)}
      onSave={() => {
        const value = held.now();
        if (sameValue(value, was)) return onOpenChange(false);
        write.send({ [field.slug]: value }, () => onOpenChange(false), { [field.slug]: was });
      }}
    />
  );
}

/** The ask's one field in its layer: the control, the line under it, then Cancel and Save. */
function FieldForm({
  open,
  onOpenChange,
  trigger,
  sentence,
  field,
  held,
  pending,
  checking = false,
  error,
  value,
  problem,
  line,
  onSave,
}: Omit<LayerProps, "detail"> & {
  held: ReturnType<typeof useHeldValue>;
  pending: boolean;
  checking?: boolean;
  error: Error | null;
  value: unknown;
  problem: string | undefined;
  line: string;
  onSave: () => unknown;
}) {
  const id = useId();
  return (
    <AnchoredForm
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      title={sentence}
      act="Save"
      pending={pending}
      checking={checking}
      error={error}
      form={{ handleSubmit: onSave }}
    >
      <div
        ref={held.fieldsRef}
        onChange={held.read}
        onInput={held.read}
        className="flex flex-col gap-2"
      >
        <ValueControl field={field} id={`${id}-value`} value={value} problem={problem} />
        <p className="text-xs text-pretty text-muted-foreground" aria-live="polite">
          {line}
        </p>
      </div>
    </AnchoredForm>
  );
}
