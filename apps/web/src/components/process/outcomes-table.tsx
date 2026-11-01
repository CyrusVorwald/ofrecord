import type { Outcome, Requirement } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { EllipsisIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { AddButton, fieldId } from "@/components/card-stack";
import { Select, selectOptions, TextField } from "@/components/fields";
import { uuidv7 } from "@/lib/ids";
import { movedAt, updateRequirement } from "@/lib/process-draft";
import type { Editing } from "./part-card";
import { ReferencePicker } from "./reference-picker";
import { PolicyField, Setting } from "./requirement-settings";

// A requirement's outcomes as one compact table (wave 7, AUT-X2), as ServiceNow's approval step
// lists one row per rule: a header row of Name, What it does, and Sends back, then a row per outcome
// with its menu (Move up, Move down, a condition, Remove); a condition opens as a row under its
// outcome. Below 768 px each row stacks with its labels. Unset, the rows are the outcomes the server
// says the engine offers, and the first edit makes them the requirement's own.

// What each outcome does in the author's words (authoring A19), not the engine's "satisfies".
const effectLabels: Record<Outcome["effect"], string> = {
  satisfies: "Completes the step",
  returns: "Sends it back",
  rejects: "Rejects the case",
  vetoes: "Blocks it until overridden",
  satisfies_with_condition: "Completes it, with a condition",
};

/** A cell's label: for a screen reader beside the header row from 768 px, shown above it on a phone. */
const PhoneLabel = ({ children }: { children: ReactNode }) => (
  <span aria-hidden className="text-xs font-medium @2xl:hidden">
    {children}
  </span>
);

/** An outcome with the optional fields an edit emptied left out. */
const withoutEmpty = (o: Outcome): Outcome => {
  const { returns, condition, ...rest } = o;
  return {
    ...rest,
    ...(returns?.length ? { returns } : {}),
    ...(condition ? { condition } : {}),
  };
};

const newCondition = (): NonNullable<Outcome["condition"]> => ({
  text: "",
  owner: { role: "" },
  verifier: { role: "" },
  blocks: { closure: true },
});

/** One key per row, kept in step with the list as rows are added, removed, or moved. */
function useRowKeys(length: number) {
  const [rowKeys, setRowKeys] = useState(() => Array.from({ length }, () => uuidv7()));
  const keys =
    rowKeys.length === length
      ? rowKeys
      : [...rowKeys.slice(0, length), ...Array.from({ length: length - rowKeys.length }, uuidv7)];
  return { keys, setKeys: setRowKeys };
}

/**
 * The outcomes a decider chooses from, closed to "Outcomes · Approve, Return (the default)" and
 * opened in place into the table; unset, the outcomes the server says the engine offers, by its
 * rule alone (S6), and while the check has not answered, none to show yet.
 */
export function OutcomesSetting({
  id,
  requirement: r,
  editing,
  problems,
}: {
  id: string;
  requirement: Requirement;
  editing: Editing;
  problems: Partial<Record<string, string>>;
}) {
  const offered = editing.offered(id);
  const outcomes: Outcome[] =
    r.outcomes ??
    offered?.map((o) => ({ name: o.name, effect: o.effect as Outcome["effect"] })) ??
    [];
  const names = new Map(editing.definition.requirements.map((x) => [x.id, x.name]));
  const defaultReturns = (offered?.find((o) => o.effect === "returns")?.returns ?? []).map(
    (rid) => names.get(rid) ?? rid,
  );
  const summary = outcomes.length
    ? `${outcomes.map((o) => o.name || "Unnamed outcome").join(", ")}${r.outcomes ? "" : " (the default)"}`
    : "The default, once checked";
  return (
    <Setting id={fieldId(id, "outcomes-setting")} title="Outcomes" summary={summary}>
      <OutcomesTable
        id={id}
        requirement={r}
        outcomes={outcomes}
        defaultReturns={defaultReturns}
        editing={editing}
        problems={problems}
      />
    </Setting>
  );
}

function OutcomesTable({
  id,
  requirement: r,
  outcomes,
  defaultReturns,
  editing,
  problems,
}: {
  id: string;
  requirement: Requirement;
  /** The requirement's own, else those the server says the engine offers. */
  outcomes: Outcome[];
  /** What a Return sends back when it names nothing, by name, as the server answers it. */
  defaultReturns: string[];
  editing: Editing;
  problems: Partial<Record<string, string>>;
}) {
  const { keys, setKeys } = useRowKeys(outcomes.length);
  const others = editing.definition.requirements.filter((x) => x.id !== id);
  const set = (next: readonly Outcome[], said?: string, focus?: string) =>
    editing.change(
      (def) => updateRequirement(def, id, { outcomes: next.length ? [...next] : undefined }),
      said ? { said, undoFocus: focus, redoFocus: focus } : undefined,
    );
  const change = (i: number, patch: Partial<Outcome>) =>
    set(outcomes.map((o, n) => (n === i ? withoutEmpty({ ...o, ...patch }) : o)));
  const nameOf = (o: Outcome) => o.name || "an unnamed outcome";
  const move = (i: number, delta: -1 | 1) => {
    const next = movedAt(outcomes, i, delta);
    if (next === outcomes) return;
    setKeys(movedAt(keys, i, delta) as string[]);
    set(next, `Moved the outcome ${nameOf(outcomes[i] as Outcome)} ${delta < 0 ? "up" : "down"}`);
  };
  const remove = (i: number) => {
    setKeys(keys.filter((_, n) => n !== i));
    set(
      outcomes.filter((_, n) => n !== i),
      `Removed the outcome ${nameOf(outcomes[i] as Outcome)}`,
      fieldId(id, "add-outcome"),
    );
  };
  // Alt with an arrow moves the outcome whose row holds focus, as the card stack moves a card.
  const onRowKey = (i: number) => (event: KeyboardEvent) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    move(i, event.key === "ArrowUp" ? -1 : 1);
  };
  // The default is said as text beside an empty choice, never as a placeholder that reads as a
  // setting (authoring A18).
  const waitsFor = defaultReturns.length
    ? `Sends back to what it waits for: ${defaultReturns.join(", ")}`
    : "Sends back to what it waits for";
  return (
    // Laid out by its own width, not the screen's: in the editor's side panel a row of four
    // columns cut its select's options short ("Complet"), so there it stacks (clarity critique).
    <div className="@container flex flex-col gap-2 md:col-span-2">
      <div
        aria-hidden
        className="grid grid-cols-12 gap-2 text-xs font-medium text-muted-foreground @max-2xl:hidden"
      >
        <span className="col-span-3">Name</span>
        <span className="col-span-4">What it does</span>
        <span className="col-span-4">Sends back</span>
      </div>
      <ul aria-label="Outcomes" className="flex flex-col gap-2">
        {outcomes.map((o, i) => {
          const at = `outcomes.${i}`;
          const row = fieldId(id, at);
          return (
            <li
              key={keys[i]}
              aria-label={o.name || `Outcome ${i + 1}`}
              onKeyDown={onRowKey(i)}
              className="flex flex-col gap-2 @max-2xl:rounded-md @max-2xl:border @max-2xl:p-3"
            >
              <div className="grid gap-2 @2xl:grid-cols-12 @2xl:items-start">
                <div className="flex min-w-0 flex-col gap-1 @2xl:col-span-3">
                  <PhoneLabel>Name</PhoneLabel>
                  <TextField
                    id={fieldId(id, `${at}.name`)}
                    label={`Name of outcome ${i + 1}`}
                    hideLabel
                    value={o.name}
                    onChange={(event) => change(i, { name: event.target.value })}
                    problem={problems[`${at}.name`]}
                  />
                </div>
                <div className="flex min-w-0 flex-col gap-1 @2xl:col-span-4">
                  <PhoneLabel>What it does</PhoneLabel>
                  <Select
                    id={fieldId(id, `${at}.effect`)}
                    label={`What ${o.name || `outcome ${i + 1}`} does`}
                    hideLabel
                    value={o.effect}
                    problem={problems[`${at}.effect`]}
                    onChange={(effect) =>
                      change(i, {
                        effect: effect as Outcome["effect"],
                        returns: undefined,
                        condition:
                          effect === "satisfies_with_condition" ? newCondition() : undefined,
                      })
                    }
                  >
                    {selectOptions(Object.entries(effectLabels))}
                  </Select>
                </div>
                <div className="flex min-w-0 flex-col gap-1 @2xl:col-span-4">
                  {o.effect === "returns" && (
                    <>
                      <PhoneLabel>Sends back</PhoneLabel>
                      <ReferencePicker
                        id={fieldId(id, `${at}.returns`)}
                        label={`What ${o.name || `outcome ${i + 1}`} sends back`}
                        labelHidden
                        describedBy={`${row}-returns-default`}
                        problem={problems[`${at}.returns`]}
                        options={others.map((x) => ({ value: x.id, label: x.name }))}
                        value={o.returns ?? []}
                        onChange={(returns) => change(i, { returns })}
                      />
                      {/* Always there, so choosing moves nothing under it (review N3). */}
                      <p id={`${row}-returns-default`} className="text-xs text-muted-foreground">
                        {o.returns?.length
                          ? `Sends back to ${o.returns.map((r) => others.find((x) => x.id === r)?.name || r).join(", ")}`
                          : waitsFor}
                      </p>
                    </>
                  )}
                </div>
                <RowMenu
                  id={row}
                  name={o.name || `outcome ${i + 1}`}
                  moves={[i > 0 && -1, i < outcomes.length - 1 && 1].filter(
                    (d): d is -1 | 1 => d !== false,
                  )}
                  conditioned={!!o.condition}
                  onMove={(delta) => move(i, delta)}
                  onCondition={() =>
                    change(
                      i,
                      o.condition
                        ? { condition: undefined, effect: "satisfies" }
                        : { condition: newCondition(), effect: "satisfies_with_condition" },
                    )
                  }
                  onRemove={() => remove(i)}
                />
              </div>
              {o.condition && (
                <fieldset
                  aria-label={`The condition of ${o.name || `outcome ${i + 1}`}`}
                  className="grid gap-3 border-l-2 pl-4 md:ml-4 md:grid-cols-2"
                >
                  <ConditionFields
                    id={`${id}-outcome-${i}`}
                    condition={o.condition}
                    editing={editing}
                    problems={problems}
                    at={`${at}.condition`}
                    onChange={(condition) => change(i, { condition })}
                  />
                </fieldset>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <AddButton
          id={fieldId(id, "add-outcome")}
          onClick={() => {
            setKeys([...keys, uuidv7()]);
            set([...outcomes, { name: "", effect: "satisfies" }], "Added an outcome");
          }}
        >
          Add outcome
        </AddButton>
        {r.outcomes && (
          <Button
            variant="ghost"
            size="sm"
            touch
            onClick={() => set([], "Used the default outcomes", fieldId(id, "add-outcome"))}
          >
            Use the default outcomes
          </Button>
        )}
      </div>
    </div>
  );
}

/** An outcome's menu: Move up, Move down, Add or Remove a condition, and Remove, neutral as Remove is. */
function RowMenu({
  id,
  name,
  moves,
  conditioned,
  onMove,
  onCondition,
  onRemove,
}: {
  id: string;
  name: string;
  moves: (-1 | 1)[];
  conditioned: boolean;
  onMove: (delta: -1 | 1) => void;
  onCondition: () => void;
  onRemove: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            id={`${id}-menu`}
            variant="ghost"
            size="icon-sm"
            touch
            aria-label={`Actions for ${name}`}
            className="@max-2xl:self-end @2xl:col-span-1"
          >
            <EllipsisIcon aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="min-w-48">
        {moves.map((delta) => (
          <DropdownMenuItem key={delta} onClick={() => onMove(delta)}>
            {delta < 0 ? "Move up" : "Move down"}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onClick={onCondition}>
          {conditioned ? "Remove the condition" : "Add a condition"}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onRemove}>Remove</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type Condition = NonNullable<Outcome["condition"]>;

/** A condition's hint, who provides it, who verifies it, what it blocks, and the owner's deadline. */
function ConditionFields({
  id,
  condition: c,
  editing,
  problems,
  at,
  onChange,
}: {
  id: string;
  condition: Condition;
  editing: Editing;
  problems: Partial<Record<string, string>>;
  at: string;
  onChange: (condition: Condition) => void;
}) {
  const blocks = "milestone" in c.blocks ? c.blocks.milestone : "";
  return (
    <>
      <TextField
        id={fieldId(id, "text")}
        label="Hint"
        description="Shown to the decider before they choose it."
        value={c.text}
        onChange={(event) => onChange({ ...c, text: event.target.value })}
        problem={problems[`${at}.text`]}
      />
      <TextField
        id={fieldId(id, "deadlineDays")}
        label="Due within days"
        type="number"
        min={1}
        inputMode="numeric"
        value={c.deadlineDays ?? ""}
        onChange={(event) => {
          const { deadlineDays: _, ...rest } = c;
          const n = event.target.value === "" ? undefined : Number(event.target.value);
          onChange(n === undefined ? rest : { ...rest, deadlineDays: n });
        }}
        problem={problems[`${at}.deadlineDays`]}
      />
      <PolicyField
        id={fieldId(id, "owner")}
        label="Who provides it"
        policy={c.owner}
        kinds={["role", "members", "partyAttribute"]}
        editing={editing}
        problem={problems[`${at}.owner`]}
        onChange={(owner) => owner && onChange({ ...c, owner })}
      />
      <PolicyField
        id={fieldId(id, "verifier")}
        label="Who verifies it"
        policy={c.verifier}
        kinds={["role", "members"]}
        editing={editing}
        problem={problems[`${at}.verifier`]}
        onChange={(verifier) => verifier && onChange({ ...c, verifier })}
      />
      <Select
        id={fieldId(id, "blocks")}
        label="Until it is met, it holds"
        value={blocks}
        problem={problems[`${at}.blocks`]}
        onChange={(milestone) =>
          onChange({ ...c, blocks: milestone ? { milestone } : { closure: true } })
        }
      >
        <NativeSelectOption value="">Closing the case</NativeSelectOption>
        {selectOptions(
          editing.definition.milestones.map((m) => [m.id, m.name || "Unnamed milestone"]),
        )}
      </Select>
    </>
  );
}
