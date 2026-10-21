import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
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
import { listed } from "@/lib/history-groups";
import { formValues, type ValueField } from "@/lib/intake";
import { keys } from "@/lib/keys";
import type { RecordRow } from "@/lib/tables";
import { useUndoableWrite } from "@/lib/writes";
import { RecordLink } from "./record-table";
import { AttributeHistory } from "./value-history";

/** The id of a value's button, which "Edit record" and a closed field return focus to. */
export const valueId = (recordId: string, slug: string) => `value-${recordId}-${slug}`;

/** What a change to the record re-checks (`list-record-cases`' `rechecks`); null while unknown. */
export type Rechecks = { any: boolean; count: number | null } | null;

type Link = { record_id: string; object_slug: string };

/**
 * A record's Details, each value edited where it stands (docs/client-architecture.md, Objects and
 * records; wave 7), as Linear's and Attio's details are, with no edit mode: a press or Enter on a
 * value opens its field in place, and Escape leaves it as it was. While no open case uses the
 * record, Enter or leaving the field saves that value alone, as Attio's do. While one does, a change
 * re-checks those cases, so the changes collect in place and one "Save 2 changes" (or Enter in a
 * field) writes them together in one `update-record`, the cases re-checked once against the whole
 * new record (principle 8); leaving a field saves nothing. Once saved, a toast says what changed,
 * with Undo, which sets back exactly the values it replaced, and is refused, in the server's
 * sentence, if someone changed one since (principle 11). Each value's history is one gesture away:
 * its clock, or its right press.
 */
export function RecordDetails({
  record,
  name,
  fields,
  editable,
  rechecks,
  links,
  projectSlug,
  asOf,
}: {
  record: RecordRow;
  /** The instant the record is read at, whose values a value's history lists; none for now. */
  asOf?: string | undefined;
  /** The record's name, as the toast says it. */
  name: string;
  fields: ValueField[];
  editable: boolean;
  rechecks: Rechecks;
  /** The record each reference value names, by the Attribute's key, where the reader may follow it. */
  links: Map<string, Link>;
  projectSlug: string;
}) {
  // Unknown counts as checking: nothing is saved by leaving a field until the server has said.
  const together = rechecks?.any !== false;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [drafts, setDrafts] = useState<Readonly<Record<string, unknown>>>({});
  const returning = useRef<string | null>(null);
  const write = useValuesWrite(record, name, fields);
  const close = (slugs: readonly string[]) => {
    returning.current = slugs.at(-1) ?? null;
    setOpen((was) => new Set([...was].filter((s) => !slugs.includes(s))));
    setDrafts((was) => Object.fromEntries(Object.entries(was).filter(([s]) => !slugs.includes(s))));
  };
  useEffect(() => {
    const slug = returning.current;
    if (!slug || open.has(slug)) return;
    returning.current = null;
    focusShown(document.getElementById(valueId(record.id, slug)));
  }, [open, record.id]);
  const changed = Object.keys(drafts);
  const saveAll = () => {
    if (!changed.length) return close([...open]);
    write.send(drafts, () => close([...open]));
  };
  const field = {
    open: (slug: string) => {
      write.reset();
      setOpen((was) => new Set([...was, slug]));
    },
    draft: (slug: string, value: unknown | undefined) =>
      setDrafts((was) => {
        const { [slug]: _gone, ...rest } = was;
        return value === undefined ? rest : { ...rest, [slug]: value };
      }),
    cancel: (slug: string) => close([slug]),
    // Alone, a value saves itself; with the cases re-checked, Enter saves every change at once.
    enter: (slug: string, value: unknown) =>
      together
        ? write.send({ ...drafts, [slug]: value }, () => close([...open]))
        : write.send({ [slug]: value }, () => close([slug])),
    leave: (slug: string, value: unknown) => {
      if (!together) write.send({ [slug]: value }, () => close([slug]));
    },
  };
  return (
    <div className="flex flex-col gap-2">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm @xl:grid-cols-2">
        {fields.map((f) => (
          <DetailValue
            key={f.slug}
            record={record}
            field={f}
            fact={record.facts.find((x) => x.slug === f.slug)}
            link={links.get(f.slug)}
            editable={editable}
            editing={open.has(f.slug)}
            together={together}
            write={write}
            actions={field}
            projectSlug={projectSlug}
            asOf={asOf}
          />
        ))}
      </dl>
      {together && open.size > 0 && write.error && !fieldProblem(write.error) && (
        <ErrorMessage error={write.error} />
      )}
      {together && open.size > 0 && (
        <SaveChanges
          count={changed.length}
          rechecks={rechecks}
          pending={write.pending}
          onSave={saveAll}
          onDiscard={() => close([...open])}
        />
      )}
      {write.failed && open.size === 0 && <ErrorMessage error={write.failed} />}
    </div>
  );
}

/** Whether a refusal names a value, which its field then shows. */
const fieldProblem = (error: Error) =>
  ((error as { issues?: { path?: unknown[] }[] }).issues ?? []).some(
    (i) => i.path?.[0] === "values",
  );

/** What saving re-checks, in words that tell the editor no number they could not already know. */
const rechecksLine = (rechecks: Rechecks) => {
  const n = rechecks?.count;
  if (!n) return "Saving re-checks the open cases that use this record.";
  return n === 1
    ? "Saving re-checks the 1 open case that uses this record."
    : `Saving re-checks the ${n} open cases that use this record.`;
};

/** The bar under Details while changes collect: how many, what saving re-checks, Save and Discard. */
function SaveChanges({
  count,
  rechecks,
  pending,
  onSave,
  onDiscard,
}: {
  count: number;
  rechecks: Rechecks;
  pending: boolean;
  onSave: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 px-3 py-2 text-sm">
      <p className="mr-auto text-muted-foreground" aria-live="polite">
        {pending ? "Saving" : rechecksLine(rechecks)}
      </p>
      <Button variant="ghost" size="sm" touch onClick={onDiscard} disabled={pending}>
        Discard
      </Button>
      <Button size="sm" touch onClick={onSave} disabled={pending || count === 0}>
        {count === 1 ? "Save 1 change" : `Save ${count} changes`}
      </Button>
    </div>
  );
}

type Fact = RecordRow["facts"][number];
type Actions = {
  open: (slug: string) => void;
  draft: (slug: string, value: unknown | undefined) => void;
  cancel: (slug: string) => void;
  enter: (slug: string, value: unknown) => void;
  leave: (slug: string, value: unknown) => void;
};

function DetailValue({
  record,
  field,
  fact,
  link,
  editable,
  editing,
  together,
  write,
  actions,
  projectSlug,
  asOf,
}: {
  record: RecordRow;
  asOf: string | undefined;
  field: ValueField;
  fact: Fact | undefined;
  link: Link | undefined;
  editable: boolean;
  editing: boolean;
  together: boolean;
  write: ReturnType<typeof useValuesWrite>;
  actions: Actions;
  projectSlug: string;
}) {
  const [history, setHistory] = useState(false);
  const id = valueId(record.id, field.slug);
  // Several values in one field (Choices, or several of one type) are not set back one at a time.
  const single = !field.multiple && field.type !== "multi_select";
  const use =
    editable && single
      ? (value: unknown) => {
          setHistory(false);
          write.send({ [field.slug]: value });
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
            together={together}
            actions={actions}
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
              link={link}
              editable={editable}
              pending={write.sending.has(field.slug)}
              onEdit={() => actions.open(field.slug)}
            >
              <Shown fact={fact} link={link} projectSlug={projectSlug} />
            </ValueButton>
          </span>
          <AttributeHistory
            recordId={record.id}
            slug={field.slug}
            name={field.label}
            projectSlug={projectSlug}
            asOf={asOf}
            onUse={use}
            open={history}
            onOpenChange={setHistory}
          />
        </dd>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {editable && (
          <ContextMenuItem onClick={() => actions.open(field.slug)}>Edit</ContextMenuItem>
        )}
        <ContextMenuItem onClick={() => setHistory(true)}>View history</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A value as the server words it, a reference a link to the record it names, or Not set. */
function Shown({
  fact,
  link,
  projectSlug,
}: {
  fact: Fact | undefined;
  link: Link | undefined;
  projectSlug: string;
}) {
  if (!fact) return <span className="text-muted-foreground">Not set</span>;
  return link ? (
    <RecordLink reference={link} projectSlug={projectSlug}>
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
  link,
  editable,
  pending,
  onEdit,
  children,
}: {
  id: string;
  label: string;
  fact: Fact | undefined;
  link: Link | undefined;
  editable: boolean;
  pending: boolean;
  onEdit: () => void;
  children: ReactNode;
}) {
  if (editable && !link)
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
 * The record's values written together: `update-record` with those named, a soft write
 * (docs/client-architecture.md, Write paths) never shown before the server answers. Its toast's
 * Undo sets back exactly the values this write replaced, held with the write as it was sent, and
 * sends what this write set as `expected`, so a value someone changed since is not erased: the
 * server refuses it, naming who, and the toast says so.
 */
function useValuesWrite(record: RecordRow, name: string, fields: ValueField[]) {
  // The values each write replaced, kept with the write itself, never shared between writes.
  const replaced = useRef(new WeakMap<object, Record<string, unknown>>());
  const write = useUndoableWrite("update-record", {
    invalidates: [keys.lists("records"), keys.lists("record-history"), keys.lists("cases")],
    undo: (input, output) => {
      const was = replaced.current.get(input.values) ?? {};
      const slugs = Object.keys(input.values);
      const labels = slugs.map((s) => fields.find((f) => f.slug === s)?.label ?? s);
      return {
        // The record by its name now, which this change may have made.
        title: `Changed ${listed(labels)} of ${output.title ?? name}`,
        revert: (send) =>
          send("update-record", {
            record_id: record.id,
            values: Object.fromEntries(slugs.map((s) => [s, was[s] ?? null])),
            expected: Object.fromEntries(slugs.map((s) => [s, output.values[s] ?? null])),
          }),
      };
    },
  });
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  return {
    pending: write.isPending,
    sending: write.isPending ? sending : new Set<string>(),
    error: write.error,
    /** A refusal said beside Details once its fields have closed, as a Use this value's is. */
    failed: write.isPending ? null : write.error,
    reset: write.reset,
    send(values: Record<string, unknown>, onDone?: () => void) {
      const sent = Object.fromEntries(Object.entries(values).map(([s, v]) => [s, v ?? null]));
      replaced.current.set(
        sent,
        Object.fromEntries(Object.keys(sent).map((s) => [s, record.values[s] ?? null])),
      );
      setSending(new Set(Object.keys(sent)));
      write.mutate({ record_id: record.id, values: sent }, { onSuccess: () => onDone?.() });
    },
  };
}

/** A value's field in place: Enter saves, Escape cancels; what leaving does is the record's. */
function ValueEditor({
  record,
  field,
  write,
  together,
  actions,
}: {
  record: RecordRow;
  field: ValueField;
  write: ReturnType<typeof useValuesWrite>;
  together: boolean;
  actions: Actions;
}) {
  const base = useId();
  const id = `${base}-${field.slug}`;
  const form = useRef<HTMLFormElement>(null);
  const changed = useRef(false);
  const { problems, unshown } = useProblems(write.error, [[`values.${field.slug}`, id]]);
  useEffect(() => focusShown(document.getElementById(id)), []);
  const value = () =>
    form.current ? (formValues([field], new FormData(form.current))[field.slug] ?? null) : null;
  const submit = (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!changed.current && !together) return actions.cancel(field.slug);
    actions.enter(field.slug, changed.current ? value() : record.values[field.slug]);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      actions.cancel(field.slug);
      return;
    }
    // Enter saves from any control but a long text, where Cmd or Ctrl with Enter does.
    const long = (event.target as HTMLElement).tagName === "TEXTAREA";
    if (event.key === "Enter" && !event.shiftKey && (!long || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };
  const onBlur = (event: FocusEvent<HTMLFormElement>) => {
    if (form.current?.contains(event.relatedTarget as Node | null)) return;
    if (!changed.current) return together ? undefined : actions.cancel(field.slug);
    actions.leave(field.slug, value());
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
        actions.draft(field.slug, value());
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
      {unshown && !together && <ErrorMessage error={unshown} />}
      {!together && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {write.pending ? "Saving" : "Press Enter to save, Escape to cancel."}
        </p>
      )}
      <p className="sr-only">{operations["update-record"].confirmation}</p>
    </form>
  );
}
