import {
  operatorsOf,
  type QueryCondition,
  type QueryFilter,
  type QueryOperator,
  valuelessOperators,
} from "@ofrecord/schemas/query";
import { filterRefusal } from "@ofrecord/schemas/query-check";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { GripVerticalIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { type ActionKey, bind, pressed } from "@/lib/actions";
import type { BaseUIKeyEvent } from "@/lib/combobox-keys";
import {
  edits,
  type FilterNode,
  type GroupMode,
  type GroupNode,
  groupOf,
  mayNest,
  nodeId,
  treeOfGroup,
} from "@/lib/filter-groups";
import type { ListField } from "@/lib/query-fields";
import { OperatorSelect, ValueInput } from "./condition-editor";

/** A row handle's keys for each of its acts, the first shown in its menu, all announced. */
const ROW_KEYS = {
  up: [bind("ArrowUp", { alt: true })],
  down: [bind("ArrowDown", { alt: true })],
  duplicate: [bind("d", { mod: true })],
  wrap: [bind("g", { mod: true })],
  remove: [bind("Delete"), bind("Backspace")],
} satisfies Record<string, [ActionKey, ...ActionKey[]]>;
type RowAct = keyof typeof ROW_KEYS;

/** The acts a row's keys take: putting it in a group only where it may nest. */
const rowActs = (nest: boolean) =>
  (Object.keys(ROW_KEYS) as RowAct[]).filter((act) => nest || act !== "wrap");

/**
 * The Advanced filter (docs/client/lists.md, Advanced filter), as Linear's and Attio's
 * nest AND and OR: the list's whole filter as a group of rows, each a condition or a group of its
 * own, every group matching all, any, or none of its rows, said beside each row after the first
 * ("Where", then "and" or "or"). Keys on a row's handle: Delete removes it, Alt with an arrow moves
 * it, Mod D duplicates it, Mod G puts it in a group; Mod Enter applies (the layer's form's own
 * key). The tree is refused before it is sent, in the server's own sentence. A `FormDialog`: Escape,
 * a press outside, or Back keep the rows as edited; Cancel discards them, and the list's filter
 * changing (an Apply, or a chip's edit) starts the editor afresh from it.
 */
export function AdvancedFilter({
  open,
  tree,
  fields,
  onApply,
  onOpenChange,
}: {
  open: boolean;
  tree: QueryFilter | undefined;
  fields: ListField[];
  onApply: (tree: QueryFilter | undefined) => void;
  onOpenChange: (open: boolean) => void;
}) {
  // Cancel starts the editor afresh, as the list's filter changing does.
  const [round, setRound] = useState(0);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Advanced filter"
      description="Group conditions to show cases that match all, any, or none of them."
    >
      <Editor
        key={`${round} ${JSON.stringify(tree ?? null)}`}
        tree={tree}
        fields={fields}
        onApply={(next) => {
          onOpenChange(false);
          onApply(next);
        }}
        onCancel={() => setRound((r) => r + 1)}
      />
    </FormDialog>
  );
}

/** The editor's state and the edits each row and group calls. */
interface Edit {
  fields: ListField[];
  change: (next: (root: GroupNode) => GroupNode) => void;
  /** Puts focus on a row's handle once the edit that moves or leaves it is drawn. */
  focusAfter: (rowId: string) => void;
}

/** A new condition on the first field, its first operator, no value yet. */
const newCondition = (fields: ListField[]): FilterNode => {
  const field = fields[0] as ListField;
  return {
    id: nodeId(),
    kind: "condition",
    condition: { field: field.key, op: operatorsOf(field)[0] as QueryOperator },
  };
};

function Editor({
  tree,
  fields,
  onApply,
  onCancel,
}: {
  tree: QueryFilter | undefined;
  fields: ListField[];
  onApply: (tree: QueryFilter | undefined) => void;
  onCancel: () => void;
}) {
  const [root, setRoot] = useState<GroupNode>(() => groupOf(tree));
  const [problem, setProblem] = useState<string>();
  const rows = useRef<HTMLDivElement>(null);
  const focusing = useRef<string | null>(null);
  // After each draw: an edit that moved or left a row has asked for its handle's focus.
  useEffect(() => {
    const id = focusing.current;
    if (id === null) return;
    focusing.current = null;
    handleIn(rows.current, (row) => row === id)?.focus();
  });
  const change = (next: (root: GroupNode) => GroupNode) => {
    setRoot(next);
    setProblem(undefined);
  };
  const apply = () => {
    const out = treeOfGroup(root);
    const refusal =
      out &&
      filterRefusal(out, {
        subject: "cases",
        asOf: false,
        fieldOf: (_s, key) => fields.find((f) => f.key === key),
      });
    if (refusal) setProblem(refusal.message);
    else onApply(out);
  };
  return (
    <DialogForm
      form={{ handleSubmit: apply, reset: onCancel }}
      label="Advanced filter"
      act="Apply"
      pending={false}
    >
      <div ref={rows} className="min-w-0">
        <Group
          node={root}
          depth={1}
          edit={{ fields, change, focusAfter: (id) => (focusing.current = id) }}
        />
      </div>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </DialogForm>
  );
}

const modeWords: Record<GroupMode, string> = {
  and: "all of these",
  or: "any of these",
  none: "none of these",
};
/** The word that joins a group's rows after the first. */
const joiner = (mode: GroupMode) => (mode === "and" ? "and" : "or");

function Group({ node, depth, edit }: { node: GroupNode; depth: number; edit: Edit }) {
  const id = useId();
  const nested = depth > 1;
  return (
    <fieldset
      className={
        nested
          ? "flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/40 p-2"
          : "flex min-w-0 flex-col gap-2"
      }
    >
      <legend className="sr-only">{nested ? "Group" : "Filter"}</legend>
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <label htmlFor={`${id}-mode`}>{nested ? "Group matching" : "Cases matching"}</label>
        <NativeSelect
          id={`${id}-mode`}
          size="sm"
          value={node.mode}
          onChange={(event) =>
            edit.change((r) => edits.mode(r, node.id, event.target.value as GroupMode))
          }
        >
          {(Object.keys(modeWords) as GroupMode[]).map((m) => (
            <NativeSelectOption key={m} value={m}>
              {modeWords[m]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {node.children.length === 0 && (
        <p className="text-sm text-muted-foreground">No conditions yet.</p>
      )}
      <ol className="flex flex-col gap-2">
        {node.children.map((row, i) => (
          <li key={row.id} data-row={row.id} className="flex min-w-0 items-start gap-2">
            <span className="w-10 shrink-0 pt-1.5 text-right text-sm text-muted-foreground md:w-12">
              {i === 0 ? (
                "Where"
              ) : i === 1 && node.mode !== "none" ? (
                <button
                  type="button"
                  className="rounded-sm underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  aria-label={`Match ${node.mode === "and" ? "any" : "all"} of these instead`}
                  onClick={() =>
                    edit.change((r) => edits.mode(r, node.id, node.mode === "and" ? "or" : "and"))
                  }
                >
                  {joiner(node.mode)}
                </button>
              ) : (
                joiner(node.mode)
              )}
            </span>
            <div className="min-w-0 flex-1">
              {row.kind === "condition" ? (
                <ConditionRow node={row} edit={edit} />
              ) : (
                <Group node={row} depth={depth + 1} edit={edit} />
              )}
            </div>
            <RowHandle
              row={row}
              position={`${i + 1} of ${node.children.length}${nested ? " in the group" : ""}`}
              nest={mayNest(depth)}
              edit={edit}
            />
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
          disabled={edit.fields.length === 0}
          onClick={() => edit.change((r) => edits.add(r, node.id, newCondition(edit.fields)))}
          touch
        >
          Add condition
        </Button>
        {mayNest(depth) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            disabled={edit.fields.length === 0}
            onClick={() =>
              edit.change((r) =>
                edits.add(r, node.id, {
                  id: nodeId(),
                  kind: "group",
                  mode: "or",
                  children: [newCondition(edit.fields)],
                }),
              )
            }
            touch
          >
            Add group
          </Button>
        )}
      </div>
    </fieldset>
  );
}

/** A condition's field, operator, and value, each a control. */
function ConditionRow({
  node,
  edit,
}: {
  node: Extract<FilterNode, { kind: "condition" }>;
  edit: Edit;
}) {
  const id = useId();
  const { condition } = node;
  const field = edit.fields.find((f) => f.key === condition.field);
  const set = (next: QueryCondition) =>
    edit.change((r) => edits.replace(r, node.id, { ...node, condition: next }));
  return (
    <div className="flex min-w-0 flex-wrap items-start gap-2">
      <NativeSelect
        aria-label="Field"
        size="sm"
        value={condition.field}
        onChange={(event) => {
          const next = edit.fields.find((f) => f.key === event.target.value) as ListField;
          set({ field: next.key, op: operatorsOf(next)[0] as QueryOperator });
        }}
      >
        {!field && (
          <NativeSelectOption value={condition.field}>{condition.field}</NativeSelectOption>
        )}
        {edit.fields.map((f) => (
          <NativeSelectOption key={f.key} value={f.key}>
            {f.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {field && (
        <OperatorSelect
          field={field}
          op={condition.op}
          onChange={(op) => set({ field: condition.field, op })}
        />
      )}
      {field && !valuelessOperators.includes(condition.op) && (
        <div className="min-w-0 flex-1 basis-48">
          <ValueInput
            id={id}
            field={field}
            op={condition.op}
            value={condition.value}
            onChange={(value) => set({ ...condition, value: value as QueryCondition["value"] })}
          />
        </div>
      )}
    </div>
  );
}

/** The first row handle within `root` whose row passes `which`. */
const handleIn = (root: Element | null | undefined, which: (row: string) => boolean) =>
  [...(root?.querySelectorAll<HTMLElement>("button") ?? [])].find(
    (b) => b.dataset.rowHandle !== undefined && which(b.dataset.rowHandle),
  );

/**
 * What a key pressed on a row's handle does, if anything, read as the key registry reads keys: Cmd
 * on a Mac and Ctrl elsewhere (⌃D is not ⌘D on a Mac), and Alt with an arrow by the key.
 */
function keyed(
  event: KeyboardEvent,
  actions: Record<RowAct, () => void>,
  nest: boolean,
): (() => void) | null {
  const act = rowActs(nest).find((a) => ROW_KEYS[a].some((k) => pressed(k, event.nativeEvent)));
  return act ? actions[act] : null;
}

/** A row's handle: its menu, and the keys that move, copy, group, or remove it. */
function RowHandle({
  row,
  position,
  nest,
  edit,
}: {
  row: FilterNode;
  position: string;
  nest: boolean;
  edit: Edit;
}) {
  const what = row.kind === "condition" ? "Condition" : "Group";
  const actions = {
    remove: () => edit.change((r) => edits.remove(r, row.id)),
    up: () => edit.change((r) => edits.move(r, row.id, -1)),
    down: () => edit.change((r) => edits.move(r, row.id, 1)),
    duplicate: () => edit.change((r) => edits.duplicate(r, row.id)),
    wrap: () => edit.change((r) => edits.wrap(r, row.id)),
  };
  // On the trigger, so an act's key skips Base UI's own handler, which opens the menu on an arrow
  // whatever is held with it.
  const onKeyDown = (event: BaseUIKeyEvent) => {
    const run = keyed(event, actions, nest);
    if (!run) return;
    event.preventDefault();
    event.preventBaseUIHandler();
    // Focus stays on the row as it moves, and goes to a neighbour's handle when it is removed.
    const row = event.currentTarget.closest("li");
    const neighbour = row?.nextElementSibling ?? row?.previousElementSibling;
    const next =
      run === actions.remove ? (neighbour as HTMLElement | null)?.dataset.row : row?.dataset.row;
    if (next) edit.focusAfter(next);
    run();
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onKeyDown={onKeyDown}
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            touch
            aria-label={`${what} ${position}`}
            data-row-handle={row.id}
            aria-keyshortcuts={rowActs(nest)
              .flatMap((act) => ROW_KEYS[act].map((k) => k.aria))
              .join(" ")}
            className="shrink-0 text-muted-foreground"
          >
            <GripVerticalIcon aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuItem onClick={actions.up}>
          Move up <DropdownMenuShortcut>{ROW_KEYS.up[0].display}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={actions.down}>
          Move down <DropdownMenuShortcut>{ROW_KEYS.down[0].display}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={actions.duplicate}>
          Duplicate <DropdownMenuShortcut>{ROW_KEYS.duplicate[0].display}</DropdownMenuShortcut>
        </DropdownMenuItem>
        {nest && (
          <DropdownMenuItem onClick={actions.wrap}>
            Put in a group <DropdownMenuShortcut>{ROW_KEYS.wrap[0].display}</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem variant="destructive" onClick={actions.remove}>
          Remove <DropdownMenuShortcut>{ROW_KEYS.remove[0].display}</DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
