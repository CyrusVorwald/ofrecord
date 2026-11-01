import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@ofrecord/ui/components/context-menu";
import { cn } from "@ofrecord/ui/lib/utils";
import { useState } from "react";
import { AnchoredLayer } from "@/components/anchored-form";
import { ErrorMessage } from "@/components/error-message";
import { ValueButton } from "@/components/value-edit";
import type { ValueField } from "@/lib/intake";
import type { RecordRow } from "@/lib/tables";
import { RecordLink } from "./record-table";
import {
  type Rechecks,
  RecordValueEditor,
  SaveChanges,
  useValueEdits,
  type ValueEdits,
} from "./value-edits";
import { ValueFlaw } from "./value-flaw";
import { AttributeHistory } from "./value-history";

/** The id of a value's button, which "Edit record" and a closed field return focus to. */
export const valueId = (recordId: string, slug: string) => `value-${recordId}-${slug}`;

type Link = { record_id: string; object_slug: string };

/** A value whose field needs the row's width: an address's parts, choices, or a long text. */
const wide = (field: ValueField) =>
  field.long === true || field.type === "location" || field.type === "multi_select";

/**
 * A record's Details, each value edited where it stands (docs/client/objects-and-records.md, Objects and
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
  const edits = useValueEdits({
    record,
    name,
    fields,
    rechecks,
    focusIdOf: (slug) => valueId(record.id, slug),
  });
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
            edits={edits}
            projectSlug={projectSlug}
            asOf={asOf}
          />
        ))}
      </dl>
      <SaveChanges edits={edits} rechecks={rechecks} />
      {edits.write.failed && edits.open.size === 0 && <ErrorMessage error={edits.write.failed} />}
    </div>
  );
}

type Fact = RecordRow["facts"][number];
function DetailValue({
  record,
  field,
  fact,
  link,
  editable,
  edits,
  projectSlug,
  asOf,
}: {
  record: RecordRow;
  asOf: string | undefined;
  field: ValueField;
  fact: Fact | undefined;
  link: Link | undefined;
  editable: boolean;
  edits: ValueEdits;
  projectSlug: string;
}) {
  const { write, actions } = edits;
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
  // An address is several fields: it opens in a layer beside its value, a sheet on a phone, as
  // Attio's address editor does, so nothing below it moves (re-check R2-N5).
  const inLayer = field.type === "location";
  if (edits.open.has(field.slug) && !inLayer)
    return wide(field) ? (
      <div className="col-span-full py-1">
        {/* The field's own label names it while it is open. */}
        <dt className="sr-only">{field.label}</dt>
        <dd>
          <RecordValueEditor record={record} field={field} edits={edits} />
        </dd>
      </div>
    ) : (
      // A one-line value opens in its own cell under its own label, so the grid holds (RL-16).
      <div className="flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5">
        <dt className="text-xs text-muted-foreground">{field.label}</dt>
        <dd>
          <RecordValueEditor record={record} field={field} edits={edits} inPlace />
        </dd>
      </div>
    );
  const layer = (
    <AnchoredLayer
      open={edits.open.has(field.slug)}
      onOpenChange={(open) => {
        // While changes collect, the address stays open with them until Save or Discard.
        if (!open && !edits.together) actions.cancel(field.slug);
      }}
      anchor={{
        get current() {
          return document.getElementById(id);
        },
      }}
      title={field.label}
      wide
    >
      <RecordValueEditor record={record} field={field} edits={edits} />
    </AnchoredLayer>
  );
  const cell = (
    // While its layer is open, a press in it is the layer's, never the value's menu's (R2-N5).
    <ContextMenu disabled={inLayer && edits.open.has(field.slug)}>
      <ContextMenuTrigger
        render={
          <div className="group flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 hover:bg-muted/50" />
        }
      >
        <dt className="text-xs text-muted-foreground">{field.label}</dt>
        {/* A one-line value keeps its field's height at rest, so opening it moves nothing (S8). */}
        <dd
          className={cn(
            "flex min-w-0 gap-1 wrap-anywhere",
            wide(field) ? "items-start" : "min-h-8 items-center max-md:min-h-11",
          )}
        >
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
            <ValueFlaw type={field.type} value={record.values[field.slug]} />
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
            returnTo={() => {
              const value = document.getElementById(id);
              return value?.closest("dd")?.querySelector<HTMLElement>("button, a") ?? value;
            }}
          />
          {inLayer && layer}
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
  return cell;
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
