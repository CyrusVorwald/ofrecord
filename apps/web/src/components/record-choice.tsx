import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@ofrecord/ui/components/combobox";
import { cn } from "@ofrecord/ui/lib/utils";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type AriaAttributes, useEffect, useMemo, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { useRested } from "@/hooks/use-rested";
import { SEARCH_MS } from "@/lib/case-list";
import type { ValueField } from "@/lib/intake";
import { type RecordRow, recordChoices, recordName, recordOptions } from "@/lib/tables";

/** What a field gives its control: its id and name, what describes it, the value held, and focus. */
type Control = Pick<
  AriaAttributes,
  "aria-invalid" | "aria-required" | "aria-describedby" | "aria-label"
> & {
  id: string;
  name: string;
  /** The id of the record held, or empty. */
  defaultValue: string;
  autoFocus: boolean | undefined;
};

/** A record as the choice offers it, by its name; `none`, with no id, is no record. */
interface Choice {
  id: string;
  label: string;
  /** Found by the search before the one being read, so shown but not choosable. */
  stale?: boolean;
}
const none: Choice = { id: "", label: "" };
const noRecords = { items: [], next_cursor: null };
const choiceOf = (record: RecordRow): Choice => ({
  id: record.id,
  label: recordName(record, record.facts[0]?.text ?? record.id).name,
});

/** What the choice says beside its records, or in their place, as the read stands. */
function said(read: {
  waiting: boolean;
  paused: boolean;
  typed: boolean;
  loaded: boolean;
  q: string;
  shown: number;
  more: boolean;
}): string | undefined {
  if (read.waiting)
    return read.paused ? "Waiting for a connection" : read.typed ? "Searching" : "Loading records";
  // A read that failed says why below.
  if (!read.loaded) return undefined;
  if (read.shown === 0) return read.q ? "No record matches." : "No records yet.";
  if (read.more)
    return read.q
      ? "More records match than are shown. Type more of the name."
      : "Not every record is shown. Type a name to find one.";
  return undefined;
}

/**
 * The record held, as the choice shows it: its name, read by its id, "Another record" once a read
 * finds none the reader can see, and empty until then. One object while the name stands, since a
 * new one each render would put the name back over what is typed.
 */
function useHeld(heldId: string): Choice {
  const held = useQuery({ ...recordOptions(heldId), enabled: heldId !== "" });
  const record = held.data?.items[0];
  const label = record ? choiceOf(record).label : held.isPending ? "" : "Another record";
  return useMemo(() => (heldId ? { id: heldId, label } : none), [heldId, label]);
}

/**
 * What the list offers for `typed`, read once the keys rest, and what it says of them. While the
 * next search is read the last one's records stay, not choosable, so the list does not collapse
 * and regrow on each pause, as Linear's and Attio's pickers keep theirs. With nothing typed the
 * record held comes first, after None, as Linear's picker puts the current value first. A form's
 * field that saves nowhere yet has no object, and no records.
 */
function useFound(field: ValueField, typed: string, open: boolean, held: Choice) {
  const q = useRested(typed.trim(), SEARCH_MS);
  const object = field.objectId;
  const found = useInfiniteQuery({
    ...recordChoices(object ?? "", q),
    enabled: open && object !== undefined,
    placeholderData: keepPreviousData,
  });
  const waiting =
    object !== undefined && (found.isPending || found.isPlaceholderData || typed.trim() !== q);
  const page = object === undefined ? noRecords : found.data?.pages[0];
  const read = (page?.items ?? []).filter((r) => r.id !== field.self).map(choiceOf);
  const pinned = typed.trim() === "" && held.id !== "" && held.label !== "" ? [held] : [];
  const shown = [...pinned, ...read.filter((c) => !pinned.some((p) => p.id === c.id))].map((c) =>
    waiting ? { ...c, stale: true } : c,
  );
  const items = page ? [...(!field.required && q === "" ? [none] : []), ...shown] : [];
  const saying = said({
    waiting,
    paused: found.isPaused,
    typed: typed.trim() !== "",
    loaded: page !== undefined,
    q,
    shown: shown.length,
    more: !!page?.next_cursor,
  });
  return { items, saying, error: found.isError ? found.error : undefined };
}

/**
 * A record of the field's object, found by its name as it is typed (`list-records` with `q`, read a
 * moment after the last key): the first records that match, the name itself first, then names that
 * start with it, then the rest, each in the order they were made, and a line
 * saying so when more match than are shown; for a field that may be empty, None first while nothing
 * is typed. The arrows move through the records and Enter chooses one; Escape closes the list, and
 * with the list closed it is the form's. The value travels in a hidden select of the field's name,
 * which the forms read, and a choice sends the form a change from it, as a native control does.
 */
export function RecordChoice({ field, control }: { field: ValueField; control: Control }) {
  const { name, defaultValue: heldId, ...input } = control;
  const held = useHeld(heldId);
  const [picked, setPicked] = useState<Choice>();
  const chosen = picked ?? held;
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);
  const { items, saying, error } = useFound(field, typed, open, held);
  const carrier = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (picked) carrier.current?.dispatchEvent(new Event("change", { bubbles: true }));
  }, [picked]);

  return (
    <>
      <Combobox
        items={items}
        filter={null}
        value={chosen}
        onValueChange={(next: Choice | null) => setPicked(next ?? none)}
        itemToStringLabel={(c: Choice) => c.label}
        isItemEqualToValue={(a: Choice, b: Choice) => a.id === b.id}
        // Only what the reader types searches; the name a choice fills in does not.
        onInputValueChange={(text, { reason }) => setTyped(reason === "input-change" ? text : "")}
        onOpenChange={setOpen}
      >
        <ComboboxInput
          {...input}
          // On a phone the field is a control of its value, and its sheet holds this input.
          label={field.label}
          placeholder={field.required ? "Choose one" : "None"}
          // A press or the arrows open the list; a second control here would be a second stop.
          showTrigger={false}
          data-touch
          className="max-md:h-11 md:max-w-80"
          // The form hears a choice from the select below, not each key typed here.
          onChange={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            // With the list closed, Escape is the form's, never a way to empty the field.
            if (event.key === "Escape" && !open) event.preventBaseUIHandler();
          }}
        />
        <ComboboxContent>
          <ComboboxList aria-label={field.label}>
            {(c: Choice) => (
              <ComboboxItem key={c.id} value={c} disabled={c.stale} className="max-md:min-h-11">
                {c.id ? c.label : "None"}
              </ComboboxItem>
            )}
          </ComboboxList>
          {/* One line, whether records show or none do, so it never moves from one element to
              another, emptied in between, as the list's first answer lands; with none shown it
              reads as an empty list does, centred at the list's size (review R2-N5). */}
          <p
            role="status"
            className={cn(
              "text-muted-foreground empty:p-0",
              items.length === 0 ? "py-2 text-center text-sm" : "px-2.5 pt-1 pb-2 text-xs",
            )}
          >
            {saying}
          </p>
          {error && (
            <div className="px-2.5 pb-2">
              <ErrorMessage error={error} />
            </div>
          )}
        </ComboboxContent>
      </Combobox>
      <select ref={carrier} name={name} hidden>
        <option value={chosen.id} />
      </select>
    </>
  );
}
