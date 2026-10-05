import { type AttributeTypeName, attributeTypeNames } from "@ofrecord/schemas/lists";
import { operations } from "@ofrecord/schemas/operations";
import { slugOf } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import {
  type CardStack,
  ClosedCard,
  cardId,
  fieldId,
  nameFieldId,
  OpenCard,
  useCardStack,
} from "@/components/card-stack";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { InlineConfirm } from "@/components/inline-confirm";
import { Check, Select, TextField, useProblems } from "@/components/settings/fields";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { useFocusOn } from "@/lib/focus";
import { attributeTypeLabels } from "@/lib/format";
import { keys } from "@/lib/keys";
import { type Attribute, attributeList, type DataObject, objectList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { type Option, OptionsEditor } from "./options-editor";

/** Whose attributes a list shows: an object's, or one process's own. */
export type AttributeOwner = { object_id: string } | { process_id: string };

const NEW = "new-attribute";
const ADD = "add-attribute";
const invalidates = [keys.lists("attributes")];
const choices = new Set<string>(["select", "multi_select"]);
/** Types whose number of values the type says: one, or for Choices, several. */
const counted = new Set<string>([...choices, "checkbox"]);
const flags = {
  is_required: "Required",
  is_unique: "Unique",
  is_multi_value: "Multiple values",
  is_builtin: "Built in",
} as const;
const staticRow = "rounded-lg border px-3 py-2.5";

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

const optionsOf = (config: Attribute["config"]) => (config.options as Option[] | undefined) ?? [];

/** A new attribute's slug, following its name with its words joined by underscores, as the template's are. */
const attributeSlug = (name: string) => slugOf(name, "attribute").replaceAll("-", "_");

/** What an attribute is, in words: its type, as "Party record" for a record of Party. */
const typeOf = (a: Attribute, objects: DataObject[]) => {
  const of = objects.find((o) => o.id === a.config.object_id)?.name;
  return of ? `${of} record` : attributeTypeLabels[a.type as AttributeTypeName];
};

/** What a row says under its name: its key, and once made, what was fixed when it was made. */
const madeOf = (a: Attribute | undefined, objects: DataObject[], name: string) =>
  a
    ? [
        `Key ${a.slug}`,
        typeOf(a, objects),
        a.config.currency,
        a.is_multi_value && flags.is_multi_value,
      ]
    : [name.trim() && `Key ${attributeSlug(name)}`];

/** Words in a muted row. */
const Words = ({ words }: { words: unknown[] }) => (
  <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-muted-foreground">
    {words.filter(Boolean).map((word) => (
      <span key={String(word)}>{String(word)}</span>
    ))}
  </span>
);

/** A row's summary: its name, its type, a currency, a maximum, its flags, then its options. */
function Summary({ attribute: a, objects }: { attribute: Attribute; objects: DataObject[] }) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="font-medium break-words">{a.name}</span>
      <Words
        words={[
          typeOf(a, objects),
          a.config.currency,
          a.config.max !== undefined && `Maximum ${a.config.max}`,
          ...(Object.keys(flags) as (keyof typeof flags)[]).map((key) => a[key] && flags[key]),
        ]}
      />
      <span className="basis-full text-muted-foreground empty:hidden">
        {optionsOf(a.config)
          .map((o) => o.label)
          .join(", ")}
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
  const changes = (a: Attribute) => editable && !a.is_builtin;
  const order = active.filter(changes).map((a) => a.id);
  const stack = useCardStack(order, useFocusOn());
  const { open } = stack;
  usePaletteGroups(
    useMemo(
      () =>
        editable
          ? [
              {
                value: "Attributes",
                items: [{ value: ADD, label: "Add attribute", run: () => open(NEW) }],
              },
            ]
          : [],
      [editable, open],
    ),
  );
  return (
    <div className="flex flex-col gap-3">
      {active.length ? (
        <ul aria-label="Attributes" className="flex flex-col gap-2">
          {active.map((a) => (
            <li key={a.id} className={changes(a) ? "flex flex-col" : staticRow}>
              {!changes(a) ? (
                <Summary attribute={a} objects={objects} />
              ) : stack.openId === a.id ? (
                <AttributeForm
                  attribute={a}
                  owner={owner}
                  objects={objects}
                  stack={stack}
                  after={order[order.indexOf(a.id) + 1]}
                />
              ) : (
                <ClosedCard id={a.id} stack={stack}>
                  <Summary attribute={a} objects={objects} />
                </ClosedCard>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">No attributes</p>
      )}
      {editable &&
        (stack.openId === NEW ? (
          <AttributeForm owner={owner} objects={objects} stack={stack} />
        ) : (
          <Button
            id={ADD}
            variant="outline"
            size="sm"
            touch
            className="self-start"
            onClick={() => open(NEW)}
          >
            <PlusIcon aria-hidden />
            Add attribute
          </Button>
        ))}
      {archived.length > 0 && (
        <details className="flex flex-col gap-2 text-muted-foreground">
          <summary className="rounded-sm py-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11">
            Archived ({archived.length})
          </summary>
          <ul aria-label="Archived attributes" className="flex flex-col gap-2">
            {archived.map((a) => (
              <li key={a.id} className={staticRow}>
                <Summary attribute={a} objects={objects} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function AttributeForm({
  attribute: a,
  owner,
  objects,
  stack,
  after,
}: {
  attribute?: Attribute;
  owner: AttributeOwner;
  objects: DataObject[];
  stack: CardStack;
  /** The row after it, which takes focus once it is archived. */
  after?: string | undefined;
}) {
  const id = a?.id ?? NEW;
  const [draft, setDraft] = useState(() => draftOf(a));
  const [archiving, setArchiving] = useState(false);
  const create = useWrite("create-attribute", { invalidates });
  const save = useWrite("update-attribute", { invalidates });
  const archive = useWrite("archive-attribute", { invalidates });
  const write = a ? save : create;
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const options = optionsOf(draft.config);
  const optionsId = fieldId(id, "options");
  const { problems, unshown } = useProblems(write.error, [
    ["name", nameFieldId(id)],
    ["slug", nameFieldId(id)],
    ["type", fieldId(id, "type")],
    ["is_multi_value", fieldId(id, "is_multi_value")],
    ["config.options", `${optionsId}-add`],
    ...options.map((o, i): [string, string] => [
      `config.options.${i}.label`,
      `${optionsId}-${o.id}`,
    ]),
    ["config.currency", fieldId(id, "currency")],
    ["config.max", fieldId(id, "max")],
    ["config.object_id", fieldId(id, "object")],
  ]);
  const close = () => {
    stack.close(id);
    if (!a) stack.focusOn(ADD);
  };
  const settle = (focus: string) => {
    stack.close(id);
    stack.focusOn(focus);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const { name, type, is_required, is_unique, config } = draft;
    const done = { onSuccess: (row: Attribute) => settle(cardId(row.id)) };
    if (a) save.mutate({ attribute_id: a.id, name, is_required, is_unique, config }, done);
    else
      create.mutate(
        {
          ...owner,
          name,
          type,
          is_required,
          is_unique,
          config,
          slug: attributeSlug(name),
          is_multi_value: !counted.has(type) && draft.is_multi_value,
        },
        done,
      );
  };
  const confirmArchive = a && archiving && (
    <InlineConfirm
      text={operations["archive-attribute"].confirmation}
      action="Archive attribute"
      pending={archive.isPending}
      error={archive.error}
      onConfirm={() =>
        archive.mutate(
          { attribute_id: a.id },
          { onSuccess: () => settle(after ? cardId(after) : ADD) },
        )
      }
      onCancel={() => {
        archive.reset();
        setArchiving(false);
        stack.focusOn(fieldId(id, "archive"));
      }}
    />
  );
  return (
    <form
      noValidate
      onSubmit={submit}
      aria-label={a ? `Edit ${a.name}` : "New attribute"}
      className="flex flex-col"
    >
      <OpenCard
        id={id}
        stack={{ ...stack, close }}
        label={a?.name ?? "New attribute"}
        name={draft.name}
        onName={(name) => set({ name })}
        nameProblem={problems.name ?? problems.slug}
        nameDescription={<Words words={madeOf(a, objects, draft.name)} />}
        notes={unshown && <ErrorMessage error={unshown} />}
        actions={
          confirmArchive || (
            <>
              <CommandButton
                type="submit"
                size="sm"
                touch
                pending={write.isPending}
                disabled={!!a && JSON.stringify(draft) === JSON.stringify(draftOf(a))}
              >
                {a ? "Save" : "Add attribute"}
              </CommandButton>
              <Button variant="ghost" size="sm" touch onClick={close}>
                Cancel
              </Button>
              {a && (
                <div className="max-md:basis-full md:ml-auto">
                  <Button
                    id={fieldId(id, "archive")}
                    variant="ghost"
                    size="sm"
                    touch
                    className="text-destructive"
                    onClick={() => setArchiving(true)}
                  >
                    Archive
                  </Button>
                </div>
              )}
            </>
          )
        }
      >
        <TypeFields
          id={id}
          attribute={a}
          draft={draft}
          set={set}
          problems={problems}
          objects={objects}
        />
        <div className="flex flex-col gap-3 md:col-span-2 md:flex-row md:gap-6">
          {(a || counted.has(draft.type)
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
      </OpenCard>
    </form>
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
  const options = optionsOf(draft.config);
  const optionsId = fieldId(id, "options");
  const blank = options.findIndex((_, i) => problems[`config.options.${i}.label`]);
  return (
    <>
      {!a && (
        <Select
          id={fieldId(id, "type")}
          label="Type"
          value={draft.type}
          onChange={(type) => set({ type: type as AttributeTypeName, config: {} })}
          problem={problems.type}
        >
          {attributeTypeNames.map((t) => (
            <NativeSelectOption key={t} value={t}>
              {attributeTypeLabels[t]}
            </NativeSelectOption>
          ))}
        </Select>
      )}
      {choices.has(draft.type) && (
        <OptionsEditor
          id={optionsId}
          options={options}
          onChange={(next) => setConfig({ options: next })}
          removable={(option) => !optionsOf(a?.config ?? {}).some((o) => o.id === option)}
          problem={problems["config.options"] ?? problems[`config.options.${blank}.label`]}
          invalid={blank}
        />
      )}
      {draft.type === "currency" && !a && (
        <TextField
          id={fieldId(id, "currency")}
          label="Currency"
          placeholder="USD"
          value={String(draft.config.currency ?? "")}
          onChange={(event) => setConfig({ currency: event.target.value || undefined })}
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
          value={String(draft.config.max ?? "")}
          onChange={({ target: { value } }) =>
            setConfig({ max: value === "" ? undefined : Number(value) })
          }
          problem={problems["config.max"]}
        />
      )}
      {draft.type === "record_reference" && !a && (
        <Select
          id={fieldId(id, "object")}
          label="Record of"
          value={String(draft.config.object_id ?? "")}
          onChange={(object) => setConfig({ object_id: object || undefined })}
          problem={problems["config.object_id"]}
        >
          <NativeSelectOption value="">Choose an object</NativeSelectOption>
          {objects
            .filter((o) => !o.archived_at)
            .map((o) => (
              <NativeSelectOption key={o.id} value={o.id}>
                {o.name}
              </NativeSelectOption>
            ))}
        </Select>
      )}
    </>
  );
}
