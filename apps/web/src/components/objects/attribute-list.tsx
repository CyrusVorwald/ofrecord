import { minorUnits } from "@ofrecord/schemas/currency";
import { type AttributeTypeName, countedAttributeTypes } from "@ofrecord/schemas/lists";
import { formatNumber } from "@ofrecord/schemas/number-format";
import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { cn } from "@ofrecord/ui/lib/utils";
import { useForm } from "@tanstack/react-form";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { AddButton } from "@/components/add-button";
import { typeIcons } from "@/components/attribute-types";
import { ClosedCard, cardId, fieldId, nameFieldId, useCardStack } from "@/components/card-stack";
import { CommandButton } from "@/components/command-button";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { Check, Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { useKept } from "@/hooks/use-kept";
import { inGroup, useActions } from "@/lib/actions";
import { useFocusOn } from "@/lib/focus";
import { underscoreSlug } from "@/lib/form-draft";
import { attributeTypeLabels, counted, startingCurrency } from "@/lib/format";
import { keys } from "@/lib/keys";
import { namingAttribute } from "@/lib/record-display";
import { sameValue } from "@/lib/same-value";
import { useSession } from "@/lib/session";
import {
  type Attribute,
  type AttributeUses,
  attributeList,
  attributeUseList,
  type DataObject,
  objectList,
} from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useRoundKey, useUndoableWrite, useWrite } from "@/lib/writes";
import { OptionsEditor } from "./options-editor";
import { TypePicker } from "./type-picker";

/** Whose attributes a list shows: an object's, or one process's own. */
export type AttributeOwner = { object_id: string } | { process_id: string };

const NEW = "new-attribute";
const ADD = "add-attribute";
const invalidates = [keys.lists("attributes"), keys.lists("attribute-uses")];
const choices = new Set<string>(["select", "multi_select"]);
const fixedCount = new Set<string>(countedAttributeTypes);
const flags = {
  is_required: "Required",
  is_unique: "Unique",
  is_multi_value: "Multiple values",
  is_builtin: "Built in",
} as const;

/** An attribute as its row edits it; a new one's slug follows its name. */
type Draft = Pick<Attribute, "name" | "is_required" | "is_unique" | "is_multi_value" | "config"> & {
  type: AttributeTypeName;
};

const draftOf = (a?: Attribute): Draft => ({
  name: a?.name ?? "",
  type: (a?.type ?? "text") as AttributeTypeName,
  is_required: a?.is_required ?? false,
  is_unique: a?.is_unique ?? false,
  is_multi_value: a?.is_multi_value ?? false,
  config: a?.config ?? {},
});

/** What an attribute is, in words: its type, as "Party record" for a record of Party. */
const typeOf = (a: Attribute, objects: DataObject[]) => {
  const of = objects.find((o) => o.id === a.config.object_id)?.name;
  return of ? `${of} record` : attributeTypeLabels[a.type as AttributeTypeName];
};

/** What a row says under its name once made: what was fixed when it was made. */
const madeOf = (a: Attribute | undefined, objects: DataObject[]) =>
  a ? [typeOf(a, objects), a.config.currency, a.is_multi_value && flags.is_multi_value] : [];

/**
 * The key the API reads an attribute by, under More as "Key used by the API" (authoring A36), not
 * under its name where it read as the phrase "key value"; a new one's follows its name.
 */
function ApiKey({ attribute, name }: { attribute: Attribute | undefined; name: string }) {
  const key = attribute?.slug ?? (name.trim() ? underscoreSlug(name, "attribute") : "");
  if (!key) return null;
  return (
    <Collapsible className="flex flex-col gap-1 md:col-span-2">
      <DisclosureTrigger>More</DisclosureTrigger>
      <CollapsibleContent>
        <p className="text-muted-foreground">
          Key used by the API: <code className="text-foreground">{key}</code>
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Words in a muted row. */
const Words = ({ words }: { words: unknown[] }) => (
  <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-muted-foreground">
    {words.filter(Boolean).map((word) => (
      <span key={String(word)}>{String(word)}</span>
    ))}
  </span>
);

/**
 * The attributes as Attio's table (wave 7, OR-10): Name, Type, Flags, and Used by side by side
 * from 768 px, one line each; on a phone the name over the rest.
 */
const rowGrid =
  "flex flex-wrap items-baseline gap-x-3 gap-y-0.5 md:grid md:grid-cols-12 md:gap-x-4";
const rowPad = "px-3 py-2 pointer-coarse:min-h-11";
/** Each column's share of the twelve: Name, Type, Flags, Used by. */
const cols = ["md:col-span-4", "md:col-span-2", "md:col-span-3", "md:col-span-3"] as const;

/** What uses an attribute, in a few words: "Purchase approval, the form Purchase request". */
const usedByWords = (uses: AttributeUses) =>
  [
    ...uses.processes.map((p) => (p.project_name ? `${p.name} in ${p.project_name}` : p.name)),
    ...uses.forms.map((f) => `the form ${f.name}${f.project_name ? ` in ${f.project_name}` : ""}`),
  ].join(", ");

/** Words begun with a capital, where they stand alone under the column's heading. */
const capitalized = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** A row's cells: its name, with its type's icon; its type; its flags; and what uses it. */
function Summary({
  attribute: a,
  objects,
  names = false,
  uses,
}: {
  attribute: Attribute;
  objects: DataObject[];
  /** Whether its value names each record (wave 7). */
  names?: boolean;
  /** What uses it, where the reader may define it; absent, nothing does. */
  uses?: AttributeUses | undefined;
}) {
  const Icon = typeIcons[a.type as AttributeTypeName];
  const options = (a.config.options ?? []).map((o) => o.label).join(", ");
  return (
    <span className={rowGrid}>
      <span className={cn(cols[0], "flex min-w-0 items-baseline gap-2 max-md:basis-full")}>
        <Icon aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground" />
        <span className="font-medium break-words">{a.name}</span>
        {names && <span className="text-xs text-muted-foreground">Names each record</span>}
      </span>
      <span className={cn(cols[1], "min-w-0 text-muted-foreground")}>
        <Words
          words={[
            typeOf(a, objects),
            a.config.currency,
            a.config.max !== undefined && `Maximum ${a.config.max}`,
            placesWords(a),
          ]}
        />
        {options && <span className="block truncate text-xs">{options}</span>}
      </span>
      <span className={cn(cols[2], "min-w-0")}>
        <Words
          words={(Object.keys(flags) as (keyof typeof flags)[]).map((key) => a[key] && flags[key])}
        />
      </span>
      {/* One line from 768 px, as the table's rows are; the whole of it in its title. */}
      <span
        className={cn(cols[3], "min-w-0 text-muted-foreground md:truncate")}
        title={uses && capitalized(usedByWords(uses))}
      >
        {uses && (
          <>
            <span className="md:hidden">Used by {usedByWords(uses)}</span>
            <span className="max-md:hidden">
              <span className="sr-only">Used by </span>
              {capitalized(usedByWords(uses))}
            </span>
          </>
        )}
      </span>
    </span>
  );
}

export function AttributeList({
  owner,
  projectId,
  editable,
}: {
  owner: AttributeOwner;
  projectId: string;
  editable: boolean;
}) {
  const rows = useSuspenseQuery(attributeList(owner)).data.items;
  const objects = useSuspenseQuery(objectList(projectId)).data.items;
  const active = rows.filter((a) => !a.archived_at);
  const archived = rows.filter((a) => a.archived_at);
  const ownerId = "object_id" in owner ? owner.object_id : undefined;
  const owned = objects.find((o) => o.id === ownerId);
  const namingId = owned ? namingAttribute(owned, rows)?.id : undefined;
  const changes = (a: Attribute) => editable && !a.is_builtin;
  const order = active.filter(changes).map((a) => a.id);
  // An attribute's row does not move: the list keeps the order they were made in. The row that
  // is open is edited in the dialog, never in place.
  const [openId, setOpenId] = useState<string | null>(null);
  const stack = useCardStack(order, useFocusOn(), [openId, setOpenId], false);
  const { open } = stack;
  useActions(
    editable
      ? inGroup("Attributes", [
          { id: ADD, label: "Add attribute", kind: "focus", run: () => open(NEW) },
        ])
      : [],
  );
  // What uses each, for who may define them; the archive of one in use is not offered (OR-10).
  const uses = new Map(
    (useQuery({ ...attributeUseList(ownerOf(owner)), enabled: editable }).data?.items ?? []).map(
      (u) => [u.attribute_id, u],
    ),
  );
  const organization = useSession().organization.name;
  return (
    <div className="flex flex-col gap-3">
      {owned && owned.project_id === null && (
        // Party is one object for the whole organization, edited from inside a project (OBJ-X5).
        <p className="text-muted-foreground">
          {owned.plural_name} are shared by every project in {organization}. Changes here apply
          everywhere.
        </p>
      )}
      {owned && (
        <RecordNaming object={owned} attributes={active} namingId={namingId} editable={editable} />
      )}
      {active.length ? (
        <div className="rounded-lg border">
          <div
            aria-hidden
            className={cn(
              rowGrid,
              rowPad,
              "border-b text-xs font-medium text-muted-foreground max-md:hidden",
            )}
          >
            <span className={cols[0]}>Name</span>
            <span className={cols[1]}>Type</span>
            <span className={cols[2]}>Flags</span>
            <span className={cols[3]}>{editable ? "Used by" : ""}</span>
          </div>
          <ul aria-label="Attributes" className="flex flex-col divide-y">
            {active.map((a) => (
              <li key={a.id}>
                {!changes(a) ? (
                  <div className={rowPad}>
                    <Summary
                      attribute={a}
                      objects={objects}
                      names={a.id === namingId}
                      uses={uses.get(a.id)}
                    />
                  </div>
                ) : (
                  <ClosedCard
                    id={a.id}
                    stack={stack}
                    bare
                    aria-haspopup="dialog"
                    className={cn(rowPad, "block w-full hover:bg-muted")}
                  >
                    <Summary
                      attribute={a}
                      objects={objects}
                      names={a.id === namingId}
                      uses={uses.get(a.id)}
                    />
                  </ClosedCard>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-muted-foreground">No attributes</p>
      )}
      {editable && (
        <AddButton id={ADD} aria-haspopup="dialog" onClick={() => open(NEW)}>
          Add attribute
        </AddButton>
      )}
      {editable && (
        <AttributeDialog
          openId={openId}
          close={() => setOpenId(null)}
          active={active}
          order={order}
          owner={owner}
          objects={objects}
          uses={uses}
        />
      )}
      {archived.length > 0 && (
        <Collapsible className="flex flex-col gap-2 text-muted-foreground">
          <DisclosureTrigger>Archived ({archived.length})</DisclosureTrigger>
          <CollapsibleContent
            render={
              <ul
                aria-label="Archived attributes"
                className="flex flex-col divide-y rounded-lg border"
              />
            }
          >
            {archived.map((a) => (
              <li key={a.id} className={cn(rowPad, "flex items-center gap-3")}>
                <div className="min-w-0 flex-1">
                  <Summary attribute={a} objects={objects} names={a.id === namingId} />
                </div>
                {changes(a) && <RestoreAttribute attribute={a} />}
              </li>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

/**
 * Restore on an archived attribute's row: the way back once Archive's toast has gone (FB-1), its
 * values as they were; the row moves to the list above once the server has it.
 */
function RestoreAttribute({ attribute }: { attribute: Attribute }) {
  // Restored, it says so, in place of the archive's toast and its Undo (clarity critique).
  const restore = useWrite("restore-attribute", {
    invalidates,
    onSuccess: () => say(`Restored ${attribute.name}`, { key: `attribute:${attribute.id}` }),
  });
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <CommandButton
        variant="outline"
        size="sm"
        touch
        write={restore}
        showError={false}
        aria-label={`Restore ${attribute.name}`}
        onClick={() => restore.mutate({ attribute_id: attribute.id })}
      >
        Restore
      </CommandButton>
      {restore.error && <ErrorMessage error={restore.error} />}
    </div>
  );
}

/**
 * Adding and editing open one dialog over the list, which never moves (wave 7, CT-3), as Attio's
 * Create attribute does; the row or Add attribute takes focus back as it closes.
 */
function AttributeDialog({
  openId,
  close,
  active,
  order,
  owner,
  objects,
  uses,
}: {
  openId: string | null;
  close: () => void;
  active: Attribute[];
  order: string[];
  owner: AttributeOwner;
  objects: DataObject[];
  uses: Map<string, AttributeUses>;
}) {
  // The row last opened, or the one an edit leaves focus on, which takes focus as it closes; a
  // row just made takes it once the list shows it.
  const lastOpen = useRef<string>(NEW);
  // The attribute the form edits stays mounted while the dialog is closed, so Escape or a press
  // outside keeps what was typed and the closing dialog keeps its body (review S4); a save starts
  // the next round afresh, as Cancel resets the form.
  const shown = useKept(openId ?? NEW, openId !== null);
  const [round, setRound] = useState(0);
  const focusOn = useFocusOn();
  useLayoutEffect(() => {
    if (openId !== null) lastOpen.current = openId;
  });
  const editing = shown === NEW ? undefined : active.find((a) => a.id === shown);
  return (
    <FormDialog
      open={openId !== null}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={editing ? `Edit ${editing.name}` : "New attribute"}
      size="lg"
      finalFocus={() =>
        document.getElementById(lastOpen.current === NEW ? ADD : cardId(lastOpen.current))
      }
    >
      <AttributeForm
        key={`${shown} ${round}`}
        attribute={editing}
        owner={owner}
        objects={objects}
        onDone={(focus) => {
          lastOpen.current = focus;
          setRound((n) => n + 1);
          close();
          focusOn(focus === NEW ? ADD : cardId(focus));
        }}
        after={editing ? order[order.indexOf(editing.id) + 1] : undefined}
        archiveRefusal={editing ? uses.get(editing.id)?.archive_refusal : undefined}
      />
    </FormDialog>
  );
}

/** The owner as `list-attribute-uses` names it. */
const ownerOf = (owner: AttributeOwner): { object_id: string } | { process_id: string } =>
  "object_id" in owner ? { object_id: owner.object_id } : { process_id: owner.process_id };

/**
 * Which Attribute names each record (wave 7, Attio's record label): a select of the Object's text
 * and record Attributes of one value, to whoever may define it, else its words. Choosing one names
 * every record, and every case about one, by it; a soft write, said in a toast with Undo.
 */
function RecordNaming({
  object,
  attributes,
  namingId,
  editable,
}: {
  object: DataObject;
  attributes: Attribute[];
  namingId: string | undefined;
  editable: boolean;
}) {
  const id = useId();
  const eligible = attributes.filter(
    (a) =>
      (a.type === "text" || a.type === "record_reference") && !a.is_multi_value && !a.archived_at,
  );
  const nameOf = (attributeId: string | null | undefined) =>
    attributes.find((a) => a.id === attributeId)?.name;
  const naming = useUndoableWrite("update-object", {
    invalidates: [
      keys.lists("objects"),
      keys.lists("records"),
      keys.lists("cases"),
      keys.lists("record-cases"),
    ],
    undo: (_input, output) => ({
      title: `Each ${object.name.toLowerCase()} is named by its ${
        nameOf(output.title_attribute_id) ?? nameOf(eligible[0]?.id) ?? "first text"
      }`,
      revert: (send) =>
        send("update-object", {
          object_id: object.id,
          title_attribute_id: object.title_attribute_id,
        }),
    }),
  });
  const current = attributes.find((a) => a.id === namingId);
  // What the rule names records by while none is chosen: the first text or record attribute, of
  // one value or several (display-name.ts).
  const ruled = attributes.find(
    (a) => (a.type === "text" || a.type === "record_reference") && !a.archived_at,
  );
  if (!editable || eligible.length === 0)
    return current ? (
      <p className="text-muted-foreground">Each record is named by its {current.name}.</p>
    ) : null;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-muted-foreground">
          Each record is named by
        </label>
        <NativeSelect
          id={id}
          size="sm"
          className="w-48"
          // The attribute chosen; with none chosen, a choice to make, so any of them can be saved,
          // the first among them too (authoring A35, review N7).
          value={object.title_attribute_id ?? ""}
          disabled={naming.isPending}
          onChange={(event) =>
            naming.mutate({ object_id: object.id, title_attribute_id: event.target.value })
          }
        >
          {!object.title_attribute_id && (
            <NativeSelectOption value="" disabled>
              Choose an attribute
            </NativeSelectOption>
          )}
          {eligible.map((a) => (
            <NativeSelectOption key={a.id} value={a.id}>
              {a.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {!object.title_attribute_id && ruled && (
        <p className="text-muted-foreground">
          Until one is chosen, each record is named by its {ruled.name}, its first text or record
          attribute.
        </p>
      )}
      {naming.error && <ErrorMessage error={naming.error} />}
    </div>
  );
}

function AttributeForm({
  attribute: a,
  owner,
  objects,
  onDone,
  after,
  archiveRefusal,
}: {
  attribute?: Attribute | undefined;
  owner: AttributeOwner;
  objects: DataObject[];
  /** Closes the dialog, focus going to the row or control named. */
  onDone: (focus: string) => void;
  /** The row after it, which takes focus once it is archived. */
  after?: string | undefined;
  /** Why it cannot be archived while something uses it, as the server would refuse it (OR-10). */
  archiveRefusal?: string | undefined;
}) {
  const id = a?.id ?? NEW;
  const create = useWrite("create-attribute", { invalidates });
  const save = useWrite("update-attribute", { invalidates });
  // Soft, with nothing leaving OfRecord (titles are a projection), so it is not asked first: the
  // row leaves the list, a toast says so with Undo, which restores it, and the Archived list's
  // Restore stays the way back once the toast has gone (final review S15; FB-1).
  const archive = useUndoableWrite("archive-attribute", { invalidates });
  const archiveNow = (attribute: Attribute) => {
    onDone(after ?? NEW);
    void archive
      .sendSaying(
        { attribute_id: attribute.id },
        {
          title: `Archived ${attribute.name}`,
          revert: (send) => send("restore-attribute", { attribute_id: attribute.id }),
          key: `attribute:${attribute.id}`,
        },
      )
      .catch(() => {});
  };
  const write = a ? save : create;
  const round = useRoundKey();
  const form = useForm({
    defaultValues: draftOf(a),
    onSubmit: async ({ value: draft }) => {
      const { name, type, is_required, is_unique, config } = draft;
      // Nothing changed: there is nothing to send.
      if (a && sameValue(draft, draftOf(a))) return onDone(a.id);
      const row = await round.send((key) =>
        a
          ? save.mutateAsync({ attribute_id: a.id, name, is_required, is_unique, config }, key)
          : create.mutateAsync(
              {
                ...owner,
                name,
                type,
                is_required,
                is_unique,
                config,
                slug: underscoreSlug(name, "attribute"),
                is_multi_value: !fixedCount.has(type) && draft.is_multi_value,
              },
              key,
            ),
      );
      form.reset();
      onDone(row.id);
    },
  });
  const set = (patch: Partial<Draft>) => {
    for (const [key, value] of Object.entries(patch))
      form.setFieldValue(key as keyof Draft, value as never);
  };
  const optionsId = fieldId(id, "options");
  const { problems, unshown } = useProblems(write.error, [
    ["name", nameFieldId(id)],
    ["slug", nameFieldId(id)],
    ["type", fieldId(id, "type")],
    ["is_multi_value", fieldId(id, "is_multi_value")],
    ["config.options", `${optionsId}-add`],
    ...(form.state.values.config.options ?? []).map((o, i): [string, string] => [
      `config.options.${i}.label`,
      `${optionsId}-${o.id}`,
    ]),
    ["config.currency", fieldId(id, "currency")],
    ["config.max", fieldId(id, "max")],
    ["config.object_id", fieldId(id, "object")],
    ["config.decimal_places", fieldId(id, "decimal_places")],
  ]);
  return (
    <DialogForm
      form={form}
      label={a ? `Edit ${a.name}` : "New attribute"}
      act={a ? "Save" : "Add attribute"}
      pending={write.isPending}
      error={unshown}
      secondary={
        a && <ArchiveButton id={id} archiveRefusal={archiveRefusal} onClick={() => archiveNow(a)} />
      }
    >
      <form.Subscribe selector={(state) => state.values}>
        {(draft) => (
          <div className="grid gap-4 md:grid-cols-2">
            <TextField
              id={nameFieldId(id)}
              label="Name"
              value={draft.name}
              onChange={(event) => set({ name: event.target.value })}
              problem={problems.name ?? problems.slug}
              description={a && <Words words={madeOf(a, objects)} />}
              aria-required
            />
            <TypeFields
              id={id}
              attribute={a}
              draft={draft}
              set={set}
              problems={problems}
              objects={objects}
            />
            <div className="flex flex-col gap-3 md:col-span-2 md:flex-row md:gap-6">
              {(a || fixedCount.has(draft.type)
                ? (["is_required", "is_unique"] as const)
                : (["is_required", "is_unique", "is_multi_value"] as const)
              ).map((key) => (
                <Check
                  key={key}
                  id={fieldId(id, key)}
                  label={flags[key]}
                  checked={draft[key]}
                  onChange={(on) => set({ [key]: on })}
                />
              ))}
            </div>
            <ApiKey attribute={a} name={draft.name} />
            {archiveRefusal && (
              <p
                id={fieldId(id, "in-use")}
                className="text-pretty text-muted-foreground md:col-span-2"
              >
                {archiveRefusal}
              </p>
            )}
          </div>
        )}
      </form.Subscribe>
    </DialogForm>
  );
}

/** Archive, apart from Save and Cancel; disabled with the reason while something uses it (OR-10). */
function ArchiveButton({
  id,
  archiveRefusal,
  onClick,
}: {
  id: string;
  archiveRefusal: string | undefined;
  onClick: () => void;
}) {
  return (
    <div className="mr-auto">
      <Button
        id={fieldId(id, "archive")}
        variant="ghost"
        size="sm"
        touch
        className="text-destructive"
        disabled={archiveRefusal !== undefined}
        focusableWhenDisabled
        aria-describedby={archiveRefusal ? fieldId(id, "in-use") : undefined}
        onClick={onClick}
      >
        Archive
      </Button>
    </div>
  );
}

function TypeFields({
  id,
  attribute: a,
  draft,
  set,
  problems,
  objects,
}: {
  id: string;
  attribute: Attribute | undefined;
  draft: Draft;
  set: (patch: Partial<Draft>) => void;
  problems: Record<string, string | undefined>;
  objects: DataObject[];
}) {
  const setConfig = (patch: Draft["config"]) => set({ config: { ...draft.config, ...patch } });
  const options = draft.config.options ?? [];
  const optionsId = fieldId(id, "options");
  const blank = options.findIndex((_, i) => problems[`config.options.${i}.label`]);
  const zone = useSession().organization.time_zone;
  return (
    <>
      {!a && (
        <TypePicker
          id={fieldId(id, "type")}
          value={draft.type}
          // A currency starts filled with the one an amount is most often in, a real value to change,
          // never a placeholder that reads as one (authoring A18).
          onChange={(type) =>
            set({ type, config: type === "currency" ? { currency: startingCurrency(zone) } : {} })
          }
          problem={problems.type}
        />
      )}
      {choices.has(draft.type) && (
        <OptionsEditor
          id={optionsId}
          options={options}
          onChange={(next) => setConfig({ options: next })}
          removable={(option) => !a?.config.options?.some((o) => o.id === option)}
          problem={problems["config.options"] ?? problems[`config.options.${blank}.label`]}
          invalid={blank}
        />
      )}
      {draft.type === "currency" && !a && (
        <TextField
          id={fieldId(id, "currency")}
          label="Currency"
          value={draft.config.currency ?? ""}
          onChange={(event) => {
            const currency = event.target.value || undefined;
            // Places past the new code's own decimals are dropped, as its select offers none.
            const places = draft.config.decimal_places;
            const past = places !== undefined && places > minorUnits(currency ?? "");
            setConfig({ currency, ...(past ? { decimal_places: undefined } : {}) });
          }}
          problem={problems["config.currency"]}
          spellCheck={false}
        />
      )}
      {draft.type === "rating" && (
        <TextField
          id={fieldId(id, "max")}
          label="Maximum"
          type="number"
          inputMode="numeric"
          min={1}
          max={10}
          value={draft.config.max?.toString() ?? ""}
          onChange={({ target: { value } }) =>
            setConfig({ max: value === "" ? undefined : Number(value) })
          }
          problem={problems["config.max"]}
        />
      )}
      {(draft.type === "number" || draft.type === "currency") && (
        <DecimalPlaces
          id={fieldId(id, "decimal_places")}
          draft={draft}
          onChange={(places) => setConfig({ decimal_places: places })}
          problem={problems["config.decimal_places"]}
        />
      )}
      {draft.type === "record_reference" && !a && (
        <Select
          id={fieldId(id, "object")}
          label="Record of"
          value={draft.config.object_id ?? ""}
          onChange={(object) => setConfig({ object_id: object || undefined })}
          problem={problems["config.object_id"]}
        >
          <NativeSelectOption value="">Choose an object</NativeSelectOption>
          {selectOptions(objects.filter((o) => !o.archived_at).map((o) => [o.id, o.name]))}
        </Select>
      )}
    </>
  );
}

/**
 * A row's words for its decimal places: none when not set or a currency's own, which are no
 * setting, as its select says; "No decimal places" for 0.
 */
function placesWords(a: Attribute) {
  const places = a.config.decimal_places;
  if (
    places === undefined ||
    (a.type === "currency" && places === minorUnits(a.config.currency ?? ""))
  )
    return false;
  return places === 0 ? "No decimal places" : counted(places, "decimal place");
}

/** The value every choice of decimal places shows at its places, as Attio's number format does. */
const EXAMPLE = "1250.5";

/**
 * A number's or currency's decimal places (Attio's number format; DECISIONS.md, decimal places),
 * each choice showing 1250.5 at its places. A number offers "As typed" and 0 to 4. A currency
 * offers 0 up to its own decimals, which are no setting: chosen, it sends none, and it is chosen
 * while none is set. A setting the choices do not offer, made through the API, shows as it is.
 */
function DecimalPlaces({
  id,
  draft,
  onChange,
  problem,
}: {
  id: string;
  draft: Draft;
  onChange: (places: number | undefined) => void;
  problem: string | undefined;
}) {
  const held = draft.config.decimal_places;
  const code = draft.type === "currency" ? (draft.config.currency ?? "") : undefined;
  const own = code === undefined ? undefined : minorUnits(code);
  const offered = Array.from({ length: (own ?? 4) + 1 }, (_, places) => places);
  if (
    held !== undefined &&
    Number.isInteger(held) &&
    held >= 0 &&
    held <= 4 &&
    !offered.includes(held)
  )
    offered.push(held);
  const whose = code && /^[A-Z]{3}$/.test(code) ? `${code}'s` : "the currency's";
  const label = (places: number) =>
    `${places} · ${formatNumber(EXAMPLE, { currency: code, decimal_places: places })}${places === own ? ` (${whose} decimals)` : ""}`;
  return (
    <Select
      id={id}
      label="Decimal places"
      value={held === undefined || held === own ? "" : String(held)}
      onChange={(value) => onChange(value === "" ? undefined : Number(value))}
      problem={problem}
    >
      {own === undefined && <NativeSelectOption value="">As typed</NativeSelectOption>}
      {offered.map((places) => (
        <NativeSelectOption key={places} value={places === own ? "" : String(places)}>
          {label(places)}
        </NativeSelectOption>
      ))}
    </Select>
  );
}
