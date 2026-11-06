import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import type { QueryKey } from "@tanstack/react-query";
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { useProblems } from "@/components/fields";
import { ValueEdit } from "@/components/value-edit";
import { focusShown } from "@/lib/focus";
import { counted } from "@/lib/format";
import { listed } from "@/lib/history-groups";
import type { ValueField } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { sameValue } from "@/lib/same-value";
import { useUndoableWrite } from "@/lib/writes";

// A record's values changed where they stand (wave 7, OR-4), the one way a record's value is
// written, from its own page or from a case that uses it (CMP-2; DECISIONS.md, the entry on one
// write path for a record's value): `update-record`, a soft write, never shown before the server
// answers, with Undo, and `expected` set to what each field opened with.

/** What a change to the record re-checks (`list-record-cases`' `rechecks`); null while unknown. */
export type Rechecks = { any: boolean; count: number | null } | null;

/** The record a change is written to: its id and its values now. */
export type EditedRecord = { id: string; values: Readonly<Record<string, unknown>> };

/**
 * The record's values written together: `update-record` with those named, a soft write
 * (docs/client-architecture.md, Write paths) never shown before the server answers. It sends what
 * each field opened with as `expected`, so a value someone changed since is not replaced without a
 * word: the server refuses it at the value, naming who. Its toast's Undo sets back exactly the
 * values this write replaced and sends what this write set as `expected`, refused the same way.
 */
export function useValuesWrite(
  record: EditedRecord,
  name: string,
  fields: ValueField[],
  invalidates: QueryKey[] = [],
) {
  // The values each write replaced, kept with the write itself, never shared between writes.
  const replaced = useRef(new WeakMap<object, Record<string, unknown>>());
  const write = useUndoableWrite("update-record", {
    invalidates: [
      keys.lists("records"),
      keys.lists("record-history"),
      keys.lists("cases"),
      ...invalidates,
    ],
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
    /** A refusal said beside the values once their fields have closed, as a Use this value's is. */
    failed: write.isPending ? null : write.error,
    reset: write.reset,
    send(
      values: Record<string, unknown>,
      onDone?: () => void,
      expected?: Readonly<Record<string, unknown>>,
    ) {
      const sent = Object.fromEntries(Object.entries(values).map(([s, v]) => [s, v ?? null]));
      replaced.current.set(
        sent,
        Object.fromEntries(Object.keys(sent).map((s) => [s, record.values[s] ?? null])),
      );
      setSending(new Set(Object.keys(sent)));
      const held = expected
        ? Object.fromEntries(Object.keys(sent).map((s) => [s, expected[s] ?? null]))
        : undefined;
      write.mutate(
        { record_id: record.id, values: sent, ...(held ? { expected: held } : {}) },
        { onSuccess: () => onDone?.() },
      );
    },
  };
}

/** What a field in place may do, as the edits' owner answers it. */
type EditActions = {
  open: (slug: string) => void;
  draft: (slug: string, value: unknown | undefined) => void;
  cancel: (slug: string) => void;
  enter: (slug: string, value: unknown) => void;
  leave: (slug: string, value: unknown) => void;
};

/**
 * A record's values open in place, from its Details or a case's facts. While no open case uses the
 * record, Enter or leaving a field saves that value alone, as Attio's do. While one does, a change
 * re-checks those cases, so the changes collect and one "Save 2 changes" (or Enter in a field)
 * writes them together in one `update-record`, the cases re-checked once against the whole new
 * record (DECISIONS.md, the entry on several values saved together); leaving a field saves nothing.
 * A closed field returns focus to its value, `focusIdOf` its slug.
 */
export function useValueEdits({
  record,
  name,
  fields,
  rechecks,
  focusIdOf,
  invalidates,
}: {
  record: EditedRecord;
  name: string;
  fields: ValueField[];
  rechecks: Rechecks;
  focusIdOf: (slug: string) => string;
  invalidates?: QueryKey[];
}) {
  // Unknown counts as checking: nothing is saved by leaving a field until the server has said.
  const together = rechecks?.any !== false;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [drafts, setDrafts] = useState<Readonly<Record<string, unknown>>>({});
  // What each field opened with, sent as `expected` with its change.
  const opened = useRef<Record<string, unknown>>({});
  const returning = useRef<string | null>(null);
  const write = useValuesWrite(record, name, fields, invalidates);
  const close = (slugs: readonly string[]) => {
    returning.current = slugs.at(-1) ?? null;
    setOpen((was) => new Set([...was].filter((s) => !slugs.includes(s))));
    setDrafts((was) => Object.fromEntries(Object.entries(was).filter(([s]) => !slugs.includes(s))));
  };
  useEffect(() => {
    const slug = returning.current;
    if (!slug || open.has(slug)) return;
    returning.current = null;
    focusShown(document.getElementById(focusIdOf(slug)));
  }, [open, focusIdOf]);
  // A value changed from elsewhere while its field is open here (a returned ask's Change, another
  // tab) closes the field, so no draft stands over a value it was not opened on (re-check nit).
  const valuesNow = JSON.stringify(record.values);
  const closeMoved = useEffectEvent((values: string) => {
    if (write.pending) return;
    const now = JSON.parse(values) as Record<string, unknown>;
    const moved = [...open].filter(
      (slug) => slug in opened.current && !sameValue(now[slug] ?? null, opened.current[slug]),
    );
    if (moved.length) close(moved);
  });
  useEffect(() => closeMoved(valuesNow), [valuesNow]);
  const changed = Object.keys(drafts);
  const send = (values: Record<string, unknown>, slugs: readonly string[]) =>
    write.send(values, () => close(slugs), opened.current);
  const actions: EditActions = {
    open: (slug) => {
      write.reset();
      opened.current[slug] = record.values[slug] ?? null;
      setOpen((was) => new Set([...was, slug]));
    },
    draft: (slug, value) =>
      setDrafts((was) => {
        const { [slug]: _gone, ...rest } = was;
        return value === undefined ? rest : { ...rest, [slug]: value };
      }),
    cancel: (slug) => close([slug]),
    // Alone, a value saves itself; with the cases re-checked, Enter saves every change at once.
    enter: (slug, value) =>
      together ? send({ ...drafts, [slug]: value }, [...open]) : send({ [slug]: value }, [slug]),
    leave: (slug, value) => {
      if (!together) send({ [slug]: value }, [slug]);
    },
  };
  return {
    open,
    together,
    write,
    actions,
    count: changed.length,
    saveAll: () => (changed.length ? send(drafts, [...open]) : close([...open])),
    discard: () => close([...open]),
  };
}

export type ValueEdits = ReturnType<typeof useValueEdits>;

/** What saving re-checks, in words that tell the editor no number they could not already know. */
export const rechecksLine = (rechecks: Rechecks) => {
  const n = rechecks?.count;
  if (!n) return "Saving re-checks the open cases that use this record.";
  return n === 1
    ? "Saving re-checks the 1 open case that uses this record."
    : `Saving re-checks the ${n} open cases that use this record.`;
};

/**
 * The bar while changes collect, floating at the foot of the screen so nothing in the page moves
 * as it comes and goes (interaction standard ST-2): how many, what saving re-checks, Save and
 * Discard, with a refusal no field shows above them in it.
 */
export function SaveChanges({ edits, rechecks }: { edits: ValueEdits; rechecks: Rechecks }) {
  if (!edits.together || edits.open.size === 0) return null;
  return <SaveBar edits={edits} rechecks={rechecks} />;
}

/**
 * Clear of the home indicator, and above a phone's decision bar as the toasts are; while it shows,
 * the page scrolls a focused field clear of it and the toasts rise above it (`data-save-bar` and
 * `--save-bar` on the document, `globals.css`), so it never covers what has focus (AX-17).
 */
function SaveBar({ edits, rechecks }: { edits: ValueEdits; rechecks: Rechecks }) {
  const { write, count } = edits;
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = document.documentElement;
    const shown = bar.current;
    if (!shown) return;
    const measure = () =>
      root.style.setProperty("--save-bar", `${shown.getBoundingClientRect().height}px`);
    const sized = new ResizeObserver(measure);
    sized.observe(shown);
    measure();
    root.dataset.saveBar = "";
    return () => {
      sized.disconnect();
      delete root.dataset.saveBar;
      root.style.removeProperty("--save-bar");
    };
  }, []);
  return (
    <section
      ref={bar}
      aria-label="Changes to save"
      className="fixed inset-x-4 bottom-safe-4 z-40 mx-auto flex max-w-xl flex-col gap-2 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg max-md:bottom-safe-20"
    >
      {write.error && !fieldProblem(write.error) && <ErrorMessage error={write.error} />}
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-muted-foreground" aria-live="polite">
          {write.pending ? "Saving" : rechecksLine(rechecks)}
        </p>
        <Button variant="ghost" size="sm" touch onClick={edits.discard} disabled={write.pending}>
          Discard
        </Button>
        <Button size="sm" touch onClick={edits.saveAll} disabled={write.pending || count === 0}>
          {`Save ${counted(count, "change")}`}
        </Button>
      </div>
    </section>
  );
}

/** Whether a refusal names a value, which its field then shows. */
const fieldProblem = (error: Error) =>
  ((error as { issues?: { path?: unknown[] }[] }).issues ?? []).some(
    (i) => i.path?.[0] === "values",
  );

/** A record's value's field in place (`ValueEdit`): Enter saves, Escape cancels; what leaving does is the edits'. */
export function RecordValueEditor({
  record,
  field,
  edits,
  inPlace = false,
  children,
}: {
  record: EditedRecord;
  field: ValueField;
  edits: ValueEdits;
  /** At the value's own size, under its own label, as a record's Details opens it (RL-16). */
  inPlace?: boolean;
  children?: ReactNode;
}) {
  const base = useId();
  const id = `${base}-${field.slug}`;
  const { write, together, actions } = edits;
  const { problems, unshown } = useProblems(write.error, [[`values.${field.slug}`, id]]);
  return (
    <ValueEdit
      field={{ ...field, self: record.id }}
      id={id}
      value={record.values[field.slug]}
      problem={problems[`values.${field.slug}`]}
      pending={write.pending}
      keepOnLeave={together}
      onDraft={(value) => actions.draft(field.slug, value)}
      onEnter={(value, changed) =>
        !changed && !together ? actions.cancel(field.slug) : actions.enter(field.slug, value)
      }
      onLeave={(value) => actions.leave(field.slug, value)}
      onCancel={() => actions.cancel(field.slug)}
      inPlace={inPlace}
    >
      {unshown && !together && <ErrorMessage error={unshown} />}
      {!together && (
        // In place the keys are said to a screen reader alone, as Attio's field says nothing more.
        <p className={inPlace ? "sr-only" : "text-xs text-muted-foreground"} aria-live="polite">
          {write.pending ? "Saving" : "Press Enter to save, Escape to cancel."}
        </p>
      )}
      {children}
      <p className="sr-only">{operations["update-record"].confirmation}</p>
    </ValueEdit>
  );
}
