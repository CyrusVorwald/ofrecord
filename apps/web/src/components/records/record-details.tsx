import { operations } from "@ofrecord/schemas/operations";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@ofrecord/ui/components/context-menu";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ErrorMessage } from "@/components/error-message";
import { useProblems } from "@/components/fields";
import { ValueControl } from "@/components/value-control";
import { focusShown } from "@/lib/focus";
import { formValues, type ValueField } from "@/lib/intake";
import { keys } from "@/lib/keys";
import type { RecordRow } from "@/lib/tables";
import { useUndoableWrite } from "@/lib/writes";
import { RecordLink } from "./record-table";
import { AttributeHistory } from "./value-history";

/** The id of a value's button, which "Edit record" and a closed editor return focus to. */
export const valueId = (recordId: string, slug: string) => `value-${recordId}-${slug}`;

/**
 * A record's Details, each value edited where it stands (docs/client-architecture.md, Objects and
 * records; wave 7), as Linear's and Attio's details are, with no edit mode and no Save: a press or
 * Enter on a value opens its field in place; Enter sends `update-record` with that one value, a
 * soft write, and Escape leaves it as it was. Leaving the field sends it too, but only while no
 * open case is about the record: a change re-evaluates those cases, so then only Enter sends it,
 * and the line under the field says how many it re-evaluates (product principle 8). Once saved, a
 * toast says what changed, with Undo, which sets the value back (principle 11). Each value's
 * history is one gesture away: its clock, or a right press.
 */
export function RecordDetails({
  record,
  name,
  fields,
  editable,
  openCases,
  projectSlug,
}: {
  record: RecordRow;
  /** The record's name, as the toast says it. */
  name: string;
  fields: ValueField[];
  editable: boolean;
  /** How many open cases a change re-evaluates; null while unknown. */
  openCases: number | null;
  projectSlug: string;
}) {
  const byField = new Map(record.facts.map((f) => [f.slug, f]));
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm @xl:grid-cols-2">
      {fields.map((field) => (
        <DetailValue
          key={field.slug}
          record={record}
          name={name}
          field={field}
          fact={byField.get(field.slug)}
          editable={editable}
          openCases={openCases}
          projectSlug={projectSlug}
        />
      ))}
    </dl>
  );
}

type Fact = RecordRow["facts"][number];

function DetailValue({
  record,
  name,
  field,
  fact,
  editable,
  openCases,
  projectSlug,
}: {
  record: RecordRow;
  name: string;
  field: ValueField;
  fact: Fact | undefined;
  editable: boolean;
  openCases: number | null;
  projectSlug: string;
}) {
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const id = valueId(record.id, field.slug);
  const write = useValueWrite(record, name, field);
  // Focus goes back to the value once its field has closed and the value is drawn again.
  const returning = useRef(false);
  const close = () => {
    returning.current = true;
    setEditing(false);
  };
  useEffect(() => {
    if (editing || !returning.current) return;
    returning.current = false;
    focusShown(document.getElementById(id));
  }, [editing, id]);
  // Several values in one field (Choices, or several of one type) are not set back one at a time.
  const single = !field.multiple && field.type !== "multi_select";
  const use =
    editable && single
      ? (value: unknown) => {
          setHistory(false);
          write.send(value);
        }
      : undefined;
  if (editing)
    return (
      <div className="col-span-full py-1">
        {/* The field's own label names it while it is open. */}
        <dt className="sr-only">{field.label}</dt>
        <dd>
          <ValueEditor
            record={record}
            field={field}
            write={write}
            openCases={openCases}
            onDone={close}
          />
        </dd>
      </div>
    );
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div className="group flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 hover:bg-muted/50" />
        }
      >
        <dt className="text-xs text-muted-foreground">{field.label}</dt>
        <dd className="flex min-w-0 items-start gap-1 wrap-anywhere">
          <span className="min-w-0 flex-1">
            <ValueButton
              id={id}
              label={field.label}
              fact={fact}
              editable={editable}
              pending={write.pending}
              onEdit={() => setEditing(true)}
            >
              <Shown fact={fact} projectSlug={projectSlug} />
            </ValueButton>
            {write.failed && <ErrorMessage error={write.failed} />}
          </span>
          <AttributeHistory
            recordId={record.id}
            slug={field.slug}
            name={field.label}
            projectSlug={projectSlug}
            onUse={use}
            open={history}
            onOpenChange={setHistory}
          />
        </dd>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {editable && <ContextMenuItem onClick={() => setEditing(true)}>Edit</ContextMenuItem>}
        <ContextMenuItem onClick={() => setHistory(true)}>View history</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A value as the server words it, a reference a link to the record it names, or Not set. */
function Shown({ fact, projectSlug }: { fact: Fact | undefined; projectSlug: string }) {
  if (!fact) return <span className="text-muted-foreground">Not set</span>;
  return fact.reference ? (
    <RecordLink reference={fact.reference} projectSlug={projectSlug}>
      {fact.text}
    </RecordLink>
  ) : (
    fact.text
  );
}

/**
 * The value, a button that opens its field where the reader may change it; a reference keeps its
 * link and offers Change beside it.
 */
function ValueButton({
  id,
  label,
  fact,
  editable,
  pending,
  onEdit,
  children,
}: {
  id: string;
  label: string;
  fact: Fact | undefined;
  editable: boolean;
  pending: boolean;
  onEdit: () => void;
  children: ReactNode;
}) {
  if (editable && !fact?.reference)
    return (
      <button
        id={id}
        type="button"
        aria-label={`${label}: ${fact?.text ?? "Not set"}. Edit`}
        onClick={onEdit}
        className={cn(
          "-mx-1 w-full rounded-sm px-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
          pending && "text-muted-foreground",
        )}
      >
        {pending ? "Saving" : children}
      </button>
    );
  return (
    <span id={id} tabIndex={editable ? -1 : undefined}>
      {children}
      {editable && (
        <button
          type="button"
          onClick={onEdit}
          className="ml-2 text-xs text-muted-foreground underline-offset-4 hover:underline"
        >
          Change<span className="sr-only"> {label}</span>
        </button>
      )}
    </span>
  );
}

/**
 * One value's write: `update-record` with that value alone, a soft write (docs/client-architecture.md,
 * Write paths) never shown before the server answers, whose toast's Undo sets back the value it
 * replaced.
 */
function useValueWrite(record: RecordRow, name: string, field: ValueField) {
  const previous = useRef<unknown>(null);
  const write = useUndoableWrite("update-record", {
    invalidates: [keys.lists("records"), keys.lists("record-history"), keys.lists("cases")],
    undo: (_input, output) => {
      const was = previous.current;
      return {
        // The record by its name now, which this change may have made.
        title: `Changed ${field.label} of ${output.title ?? name}`,
        revert: (send) =>
          send("update-record", { record_id: record.id, values: { [field.slug]: was ?? null } }),
      };
    },
  });
  return {
    pending: write.isPending,
    error: write.error,
    /** A refusal said beside the value once its field has closed, as a Use this value's is. */
    failed: write.isPending ? null : write.error,
    reset: write.reset,
    send(value: unknown, onDone?: () => void) {
      previous.current = record.values[field.slug] ?? null;
      write.mutate(
        { record_id: record.id, values: { [field.slug]: value ?? null } },
        { onSuccess: () => onDone?.() },
      );
    },
  };
}

/** A value's field in place: Enter sends, Escape cancels, leaving sends only with no open case. */
function ValueEditor({
  record,
  field,
  write,
  openCases,
  onDone,
}: {
  record: RecordRow;
  field: ValueField;
  write: ReturnType<typeof useValueWrite>;
  openCases: number | null;
  onDone: () => void;
}) {
  const base = useId();
  const id = `${base}-${field.slug}`;
  const form = useRef<HTMLFormElement>(null);
  const changed = useRef(false);
  const { problems, unshown } = useProblems(write.error, [[`values.${field.slug}`, id]]);
  // Saving re-evaluates the open cases about the record, so leaving the field does not send it.
  const guarded = openCases !== 0;
  useEffect(() => {
    write.reset();
    focusShown(document.getElementById(id));
  }, []);
  const submit = (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!changed.current || !form.current) return onDone();
    const sent = formValues([field], new FormData(form.current));
    write.send(sent[field.slug] ?? null, onDone);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onDone();
      return;
    }
    // Enter sends from any control but a long text, where Cmd or Ctrl with Enter does.
    const long = (event.target as HTMLElement).tagName === "TEXTAREA";
    if (event.key === "Enter" && !event.shiftKey && (!long || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };
  const onBlur = (event: FocusEvent<HTMLFormElement>) => {
    if (form.current?.contains(event.relatedTarget as Node | null)) return;
    if (!changed.current) return onDone();
    if (!guarded) submit();
  };
  return (
    <form
      ref={form}
      noValidate
      aria-label={`Edit ${field.label}`}
      aria-busy={write.pending || undefined}
      onSubmit={submit}
      onChange={() => {
        changed.current = true;
      }}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      className="flex flex-col gap-1.5 rounded-md bg-muted/40 p-2"
    >
      <ValueControl
        field={{ ...field, self: record.id }}
        id={id}
        problem={problems[`values.${field.slug}`]}
        value={record.values[field.slug]}
      />
      {unshown && <ErrorMessage error={unshown} />}
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {write.pending
          ? "Saving"
          : guarded && openCases !== null
            ? `Saving re-evaluates ${openCases} open ${openCases === 1 ? "case" : "cases"}. Press Enter to save, Escape to cancel.`
            : "Press Enter to save, Escape to cancel."}
      </p>
      <p className="sr-only">{operations["update-record"].confirmation}</p>
    </form>
  );
}
