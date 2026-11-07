import type { CaseDetail } from "@ofrecord/schemas";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import type { Fact } from "@/components/facts";
import { problemAt, useProblems } from "@/components/fields";
import {
  type EditedRecord,
  type Rechecks,
  RecordValueEditor,
  SaveChanges,
  useValueEdits,
  type ValueEdits,
} from "@/components/records/value-edits";
import { ValueButton, ValueEdit } from "@/components/value-edit";
import { ApiError } from "@/lib/api";
import { casePreviewOptions } from "@/lib/case";
import { useCommand } from "@/lib/command";
import { useFocusOn } from "@/lib/focus";
import { fieldOfAttribute, type ValueField } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { useOnline } from "@/lib/online";
import { sameValue } from "@/lib/same-value";
import { mayRun, sessionOptions } from "@/lib/session";
import { attributeList, objectList, processList, recordCases } from "@/lib/tables";

// A case's facts changed where they stand (wave 7, CMP-2; docs/client/case-page.md, The Case
// page). A value of the case's own Attribute is `set-fact`, a command under the case's lock, its dry
// run first saying what the change reopens. A value of its Record's is the record's, written as the
// record's own page writes it (DECISIONS.md, the entry on one write path for a record's value):
// `update-record`, the changes collected and saved together while open cases use the record, the
// line under them counting the cases it re-checks, with `expected` and Undo.

/** How long after the last change to a value its dry run is asked for. */
export const ASK_MS = 300;

/** Where a fact shows: the case's heading, its Details, or a requirement open on its own. */
export type FactPlace = "heading" | "details" | "requirement";

/** The id of a fact's button where it shows, which a closed field returns focus to. */
const factId = (place: FactPlace, slug: string) => `fact-${place}-${slug}`;

/** The case's fields by Attribute key, and which of them are its Record's. */
type FactFields = {
  fields: ReadonlyMap<string, ValueField>;
  /** The keys of the Record's Attributes, written by `update-record`. */
  onRecord: ReadonlySet<string>;
  /** Whether the reader may change a value of the case's own, and of its Record. */
  mayCase: boolean;
  mayRecord: boolean;
};

/**
 * Each fact's field, by its Attribute's key: the Attributes of the case's Record's Object and of
 * its Process, once read; a fact no Attribute holds, an intake answer saved nowhere, has none. The
 * case's own values change while it is active and the engine offers `set-fact`; its Record's while
 * it is active and the reader may run `update-record` where the Record's Object lives, a Project's
 * or, for an Organization-level Object, the Organization.
 */
export function useFactFields(detail: CaseDetail): FactFields {
  const session = useQuery(sessionOptions).data;
  const projectId = detail.case.project_id;
  const process = useQuery(processList(projectId)).data?.items.find(
    (p) => p.id === detail.case.process_id,
  );
  const objectId = process?.object_id ?? "";
  const object = useQuery(objectList(projectId)).data?.items.find((o) => o.id === objectId);
  const ofObject = useQuery({ ...attributeList({ object_id: objectId }), enabled: !!objectId }).data
    ?.items;
  const ofProcess = useQuery(attributeList({ process_id: detail.case.process_id })).data?.items;
  const live = (items: typeof ofObject) => (items ?? []).filter((a) => a.archived_at === null);
  const active = !detail.evaluation.ended;
  return {
    fields: new Map(
      [...live(ofObject), ...live(ofProcess)].map((a) => [a.slug, fieldOfAttribute(a)]),
    ),
    onRecord: new Set(live(ofObject).map((a) => a.slug)),
    mayCase: active && detail.evaluation.actions.some((a) => a.command === "set-fact"),
    mayRecord:
      active &&
      !!object &&
      !!session &&
      mayRun(session, "update-record", object.project_id ?? undefined),
  };
}

/** The case's Record as a change is written to it, with what saving it re-checks. */
export function useCaseRecord(detail: CaseDetail, may: boolean): [EditedRecord, Rechecks] {
  const recordId = detail.case.record_id;
  const rechecks =
    useInfiniteQuery({
      ...recordCases.infiniteListOptions({ record_id: recordId, limit: 50 }),
      enabled: may,
    }).data?.pages[0]?.rechecks ?? null;
  return [{ id: recordId, values: detail.values }, rechecks];
}

/** A Record's values edited from the case, re-read with the case once saved. */
function useCaseRecordEdits(
  detail: CaseDetail,
  facts: FactFields,
  focusIdOf: (slug: string) => string,
) {
  const [record, rechecks] = useCaseRecord(detail, facts.mayRecord);
  const edits = useValueEdits({
    record,
    name: detail.title,
    fields: [...facts.fields.values()].filter((f) => facts.onRecord.has(f.slug)),
    rechecks,
    focusIdOf,
    invalidates: [keys.case(detail.case.id)],
  });
  return { record, rechecks, edits };
}

/**
 * The case's facts as `Facts` and the Details list draw them, each value plain text or, where the
 * reader may change it, a button that opens its field in place, as Linear's issue properties open
 * theirs. A value of the case's own opens alone; its Record's open together, the bar under them,
 * where the last one opened shows, saying what saving re-checks.
 */
export function useFactCells(detail: CaseDetail) {
  const facts = useFactFields(detail);
  const [open, setOpen] = useState<string | null>(null);
  // Where each of the Record's values was opened, which its closing returns focus to.
  const placeOf = useRef(new Map<string, FactPlace>());
  const [lastPlace, setLastPlace] = useState<FactPlace | null>(null);
  const recordEdits = useCaseRecordEdits(detail, facts, (slug) =>
    factId(placeOf.current.get(slug) ?? "heading", slug),
  );
  const { record, edits } = recordEdits;
  // Back on the value once its field closes, as the page draws it again.
  const focusOn = useFocusOn();
  const cell = (place: FactPlace, fact: CaseDetail["facts"][number]): Fact => {
    const field = facts.fields.get(fact.slug);
    const ofRecord = facts.onRecord.has(fact.slug);
    const may = ofRecord ? facts.mayRecord : facts.mayCase;
    const here = `${place}:${fact.slug}`;
    const sourced = { source: fact.source };
    if (!field || !may) return [fact.label, fact.text, sourced];
    if (ofRecord && edits.open.has(fact.slug) && placeOf.current.get(fact.slug) === place)
      return [
        fact.label,
        <RecordValueEditor key={here} record={record} field={field} edits={edits} />,
        { wide: true },
      ];
    if (!ofRecord && open === here)
      return [
        fact.label,
        <ChangeFact
          key={here}
          detail={detail}
          field={field}
          onClose={() => {
            setOpen(null);
            focusOn(factId(place, fact.slug));
          }}
        />,
        { wide: true },
      ];
    return [
      fact.label,
      <ValueButton
        key={here}
        id={factId(place, fact.slug)}
        label={fact.label}
        fact={fact}
        editable
        pending={ofRecord && edits.write.sending.has(fact.slug)}
        onEdit={() => {
          if (!ofRecord) return setOpen(here);
          placeOf.current.set(fact.slug, place);
          setLastPlace(place);
          edits.actions.open(fact.slug);
        }}
      >
        {fact.text}
      </ValueButton>,
      sourced,
    ];
  };
  return {
    cells: (place: FactPlace, shown: CaseDetail["facts"]): Fact[] =>
      shown.map((fact) => cell(place, fact)),
    /** The Record's Save bar, under the facts where its last value was opened. */
    bar: (place: FactPlace): ReactNode =>
      lastPlace === place ? <RecordBar edits={edits} recordEdits={recordEdits} /> : null,
  };
}

/** The bar while the Record's values collect, and a refusal said once their fields have closed. */
function RecordBar({
  edits,
  recordEdits,
}: {
  edits: ValueEdits;
  recordEdits: { rechecks: Rechecks };
}) {
  return (
    <>
      <SaveChanges edits={edits} rechecks={recordEdits.rechecks} />
      {edits.write.failed && edits.open.size === 0 && <ErrorMessage error={edits.write.failed} />}
    </>
  );
}

/** What the line under a fact's field says: saving, what the change does, or the keys. */
const lineOf = (pending: boolean, said: string | undefined, early: boolean) => {
  if (pending) return "Saving";
  if (!said) return "Press Enter to change it, Escape to leave it as it was.";
  return early ? `${said} Press Enter again to change it.` : said;
};

/** A refusal the field does not show at itself, said under it; null for none. */
const beyondField = (error: unknown) =>
  error instanceof ApiError && !problemAt(error, "value") ? error : null;

/**
 * What changing a case's own value to `value` does, the `set-fact` dry run asked a moment after the
 * last change (`ASK_MS`), never while the change is out: `said` once the answer is for the value
 * shown (`current`), a refusal no field shows apart (`refused`), and `ask` to ask at once.
 */
export function useFactPreview(
  detail: CaseDetail,
  field: ValueField,
  value: unknown,
  sending: boolean,
) {
  const online = useOnline();
  const { case: row } = detail;
  // The value asked about, a moment after the last change; undefined until one was made.
  const [asked, setAsked] = useState<{ value: unknown } | undefined>(undefined);
  useEffect(() => {
    const timer = setTimeout(() => setAsked({ value }), ASK_MS);
    return () => clearTimeout(timer);
  }, [value]);
  const changed = !sameValue(value, detail.values[field.slug] ?? null);
  const preview = useQuery({
    ...casePreviewOptions("set-fact", {
      project_id: row.project_id,
      case_id: row.id,
      attribute: field.slug,
      value: asked?.value ?? null,
    }),
    enabled: asked !== undefined && changed && online && !sending,
  });
  const current = asked !== undefined && sameValue(asked.value, value);
  return {
    changed,
    current,
    said: current ? preview.data?.confirmation : undefined,
    refused: current ? beyondField(preview.error) : null,
    previewError: current ? preview.error : null,
    ask: (held: unknown) => setAsked({ value: held }),
  };
}

/**
 * A field of the case's own value open in place: as the value changes the line under it says what
 * changing it does, the command's own dry run (the requirements whose decisions it reopens
 * included); Enter sends it once that line shows, a press before asking for it and saying so;
 * Escape leaves it as it was. The case shows the change once the server has made it.
 */
function ChangeFact({
  detail,
  field,
  onClose,
}: {
  detail: CaseDetail;
  field: ValueField;
  /** Hears the field close, sent or left as it was, to return focus to the value. */
  onClose: () => void;
}) {
  const id = useId();
  const { case: row } = detail;
  const sending = useCommand("set-fact", {
    projectId: row.project_id,
    caseId: row.id,
    version: row.version,
  });
  const [value, setValue] = useState<unknown>(detail.values[field.slug] ?? null);
  const [early, setEarly] = useState(false);
  // The value changed from elsewhere while open here (a returned ask's Change): the field closes,
  // so no draft stands over a value it was not opened on (re-check nit).
  const openedOn = useRef(JSON.stringify(detail.values[field.slug] ?? null));
  const now = JSON.stringify(detail.values[field.slug] ?? null);
  const closeMoved = useEffectEvent((held: string) => {
    if (!sending.isPending && held !== openedOn.current) onClose();
  });
  useEffect(() => closeMoved(now), [now]);
  const { changed, current, said, refused, previewError, ask } = useFactPreview(
    detail,
    field,
    value,
    sending.isPending,
  );
  // The command's problem at the value until it changes; the dry run's, asked again as it changes.
  const { problems, unshown } = useProblems(sending.error, [["value", id]]);
  const send = async (held: unknown) => {
    setValue(held);
    if (sameValue(held, detail.values[field.slug] ?? null)) return onClose();
    // Sent only once what it does has shown, as a decision is.
    if (!said || !current) {
      ask(held);
      setEarly(true);
      return;
    }
    const result = await sending.send({ attribute: field.slug, value: held });
    if (result) onClose();
  };
  return (
    <ValueEdit
      field={field}
      id={id}
      value={detail.values[field.slug]}
      problem={problems.value ?? problemAt(previewError, "value")}
      pending={sending.isPending}
      keepOnLeave
      onDraft={(held) => {
        setEarly(false);
        setValue(held);
      }}
      onEnter={(held, edited) => void (edited ? send(held) : onClose())}
      onCancel={onClose}
    >
      <p className="text-xs text-pretty text-muted-foreground" aria-live="polite">
        {lineOf(sending.isPending, changed ? said : undefined, early)}
      </p>
      {refused && <ErrorMessage error={refused} />}
      {unshown && <ErrorMessage error={unshown} />}
    </ValueEdit>
  );
}
