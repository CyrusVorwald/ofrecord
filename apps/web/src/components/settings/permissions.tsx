import { type ChannelKind, type ChannelMode, channelKinds } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@ofrecord/ui/components/combobox";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { cn } from "@ofrecord/ui/lib/utils";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { type ChipOption, ChipPicker } from "@/components/chip-picker";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { apiFetch, type Output } from "@/lib/api";
import { passEscapeWhenClosed } from "@/lib/combobox-keys";
import { useFocusOn } from "@/lib/focus";
import { keys, readFreshness } from "@/lib/keys";
import { nextRow } from "@/lib/next-row";
import {
  type ClientName,
  channelKindWords,
  channelOptions,
  examplesOf,
  explainSentence,
  loosestOffered,
  modesFor,
  modeWords,
  offeredSentence,
  offeredUpTo,
  type ProjectName,
  type RuleDraft,
  type RuleExample,
  ruleDraft,
  ruleInput,
  ruleLayerWords,
  ruleOperationWords,
  ruleSentence,
  writeOperations,
} from "@/lib/permissions";
import { administersOrganization, heldIn, type Session, useSession } from "@/lib/session";
import { oauthClientList, permissionRules } from "@/lib/settings";
import { processList, projectList } from "@/lib/tables";
import { useRoundKey, useWrite } from "@/lib/writes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Rules = Output<"list-permission-rules">;
type Rule = Rules["rules"][number];
type Mode = Rules["modes"][number];

const invalidates = keys.permissionRules();
const ADD_RULE = "permissions-add-rule";
/** A rule's Edit button, which its dialogs return focus to. */
const editOf = (ruleId: string) => `rule-${ruleId}-edit`;

/** The Projects open to rules and modes, by name. */
const openProjects = (items: readonly (ProjectName & { archived_at: string | null })[]) =>
  items.filter((p) => p.archived_at === null);

/** Where the reader may set a rule: the organization's, each Project they manage, and their own. */
function placesFor(session: Session, managed: readonly ProjectName[]): ChipOption[] {
  return [
    ...(administersOrganization(session) ? [{ value: "organization", label: "Organization" }] : []),
    ...managed.map((p) => ({ value: p.id, label: p.name })),
    { value: "person", label: "Only you" },
  ];
}

/** Whether the reader may save a new version of a rule, or remove it, at its layer. */
function writes(session: Session, rule: Rule): boolean {
  if (rule.layer === "organization") return administersOrganization(session);
  if (rule.layer === "person") return rule.owner_actor_id === session.actor.id;
  return rule.project_id !== null && heldIn(session, rule.project_id).has("project.manage");
}

/**
 * Permissions (ADR 0013, section 9), as Claude Code's `/permissions`, Slack's agent tools, and
 * GitHub's rulesets: what the assistant and outside clients may do by themselves. The modes, the
 * organization's offer or one Project's choice per channel, each a select that saves at once; the
 * rules at every layer, each one plain sentence with its Project by name, edited in place by
 * pressing it, with Remove, and Add rule; and a check of one operation through one channel in one
 * Project and Process, by the same code that decides a real call, naming the rule that decides.
 * No layer lets a client decide a review or an approval.
 */
export function PermissionsPage() {
  const session = useSession();
  const { rules, modes } = useSuspenseQuery(permissionRules).data;
  const clients = useSuspenseQuery(oauthClientList).data.items;
  const projects = openProjects(useSuspenseQuery(projectList).data.items);
  const managed = projects.filter((p) => heldIn(session, p.id).has("project.manage"));
  const places = placesFor(session, managed);
  return (
    <SettingsLayout section="Permissions">
      <Modes modes={modes} managed={managed} />
      <RuleList
        rules={rules}
        clients={clients}
        projects={projects}
        places={places}
        session={session}
      />
      <Explain rules={rules} clients={clients} projects={projects} managed={managed} />
    </SettingsLayout>
  );
}

/** A settings row as Linear's: what it is and its sentence, then its control at the column's end. */
function SettingRow({
  title,
  sentence,
  children,
}: {
  title: string;
  sentence: string;
  children: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
      <span className="min-w-0 flex-1 basis-60">
        <span className="block text-sm font-medium">{title}</span>
        {/* A status, so "Saving…" and the stored choice after it are heard at the select (D-2). */}
        <span role="status" className="block text-sm text-pretty text-muted-foreground">
          {sentence}
        </span>
      </span>
      {children}
    </li>
  );
}

/**
 * The modes, for the organization or one Project the reader manages, chosen above the rows: the
 * organization's loosest offered mode per channel, or the Project's own choice.
 */
function Modes({ modes, managed }: { modes: Mode[]; managed: ProjectName[] }) {
  const id = useId();
  const admin = administersOrganization(useSession());
  const scopes: ChipOption[] = [
    ...(admin ? [{ value: "organization", label: "Organization" }] : []),
    ...managed.map((p) => ({ value: p.id, label: p.name })),
  ];
  const [scope, setScope] = useState(scopes[0]?.value ?? "organization");
  const project = managed.find((p) => p.id === scope);
  return (
    <Section
      title="Modes"
      actions={
        scopes.length > 1 && (
          <Select
            id={`${id}-scope`}
            label="Modes for"
            hideLabel
            value={scope}
            onChange={setScope}
            className="w-auto"
          >
            {selectOptions(scopes.map((s) => [s.value, s.label] as const))}
          </Select>
        )
      }
    >
      <p className="text-sm text-pretty text-muted-foreground">
        {project
          ? `What ${project.name} chooses for each channel, from what the organization offers. Where it chooses nothing, the organization's loosest mode applies.`
          : "The loosest mode each channel may take. Projects and members choose from these; where no one chose, the loosest applies."}
      </p>
      <ul aria-label="Modes" className="flex flex-col divide-y">
        {channelKinds.map((kind) =>
          project ? (
            <ChosenMode
              key={`${project.id}-${kind}`}
              kind={kind}
              modes={modes}
              place={{ layer: "project", projectId: project.id }}
            />
          ) : (
            <OfferedModes key={kind} kind={kind} modes={modes} />
          ),
        )}
      </ul>
    </Section>
  );
}

/** A kind as a control's label names it, after "Mode for". */
const kindInLabel = (kind: ChannelKind) =>
  kind === "assistant" ? "the assistant" : channelKindWords(kind);

/** The modes the organization offers a kind, stored, or every mode when it set none. */
const offeredOf = (modes: readonly Mode[], kind: ChannelKind): ChannelMode[] =>
  modes.find((m) => m.layer === "organization" && m.channel_kind === kind)?.modes ?? modesFor(kind);

/** One kind's offer as one select, the loosest mode offered, which saves the run up to it at once. */
function OfferedModes({ kind, modes }: { kind: ChannelKind; modes: Mode[] }) {
  const id = useId();
  const offline = useOfflineReason();
  const offered = offeredOf(modes, kind);
  const loosest = loosestOffered(kind, offered);
  const write = useWrite("set-permission-mode", { invalidates });
  // While saved, the mode picked, from the write's own input (D-2).
  const saving = write.isPending ? write.variables?.input.modes : undefined;
  return (
    <SettingRow
      title={channelKindWords(kind)}
      sentence={saving ? SAVING : offeredSentence(offered)}
    >
      <ModeSelect
        id={id}
        label={`Loosest mode for ${kindInLabel(kind)}`}
        value={(saving ? loosestOffered(kind, saving) : loosest) ?? ""}
        options={[...modesFor(kind)].reverse().map((m) => [m, modeWords[m]] as const)}
        unset={loosest ? undefined : offered.map((m) => modeWords[m]).join(" and ")}
        pending={write.isPending}
        describedBy={offline}
        error={write.error}
        onChange={(mode) =>
          write.mutate({
            layer: "organization",
            channel_kind: kind,
            modes: offeredUpTo(kind, mode as ChannelMode),
          })
        }
      />
    </SettingRow>
  );
}

/** A Project's or the reader's own place for a mode. */
export type ModePlace = { layer: "project"; projectId: string } | { layer: "person" };

/**
 * One kind's mode chosen at a Project or by the reader, from what the organization offers: one
 * select, saved at once, with the first choice leaving it to the layer above.
 */
export function ChosenMode({
  kind,
  modes,
  place,
}: {
  kind: ChannelKind;
  modes: Mode[];
  place: ModePlace;
}) {
  const id = useId();
  const offline = useOfflineReason();
  const offered = offeredOf(modes, kind);
  const chosen = modes.find(
    (m) =>
      m.layer === place.layer &&
      m.channel_kind === kind &&
      (place.layer === "person" || m.project_id === place.projectId),
  )?.modes[0];
  const write = useWrite("set-permission-mode", { invalidates });
  // While saved, the mode picked, from the write's own input (D-2).
  const saving = write.isPending ? write.variables?.input.modes : undefined;
  const above = place.layer === "person" ? "the project or organization" : "the organization";
  return (
    <SettingRow
      title={channelKindWords(kind)}
      sentence={
        saving
          ? SAVING
          : chosen
            ? `${modeWords[chosen]}. ${place.layer === "person" ? "A stricter mode set above you still applies." : ""}`.trim()
            : `As ${above} sets.`
      }
    >
      <ModeSelect
        id={id}
        label={`Mode for ${kindInLabel(kind)}`}
        value={(saving ? saving[0] : chosen) ?? ""}
        options={[["", `As ${above} sets`], ...offered.map((m) => [m, modeWords[m]] as const)]}
        pending={write.isPending}
        describedBy={offline}
        error={write.error}
        onChange={(mode) =>
          write.mutate({
            layer: place.layer,
            ...(place.layer === "project" ? { project_id: place.projectId } : {}),
            channel_kind: kind,
            modes: mode ? [mode as ChannelMode] : [],
          })
        }
      />
    </SettingRow>
  );
}

/** What a mode's row says while its select's choice is saved (FB-2: "Saving…" at once). */
const SAVING = "Saving…";

/**
 * A mode's select at a row's end, its refusal under it. While its write is sent it shows the mode
 * picked, the control's own pending state FB-2 allows, and takes no other pick; a refusal ends the
 * write, so the stored mode shows again (owner, 1 November).
 */
function ModeSelect({
  id,
  label,
  value,
  options,
  unset,
  pending,
  describedBy,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: (readonly [string, string])[];
  /** The stored set, in words, when no option is it. */
  unset?: string | undefined;
  pending: boolean;
  describedBy: string | undefined;
  error: Error | null;
  onChange: (value: string) => void;
}) {
  return (
    <div className={cn("flex w-full flex-col gap-1 md:w-64", pending && "opacity-50")}>
      <Select
        id={id}
        label={label}
        hideLabel
        value={value}
        // Taking no pick while saved, but kept focusable: a select disabled under focus drops it to
        // the page's body (KB-4), as the working days' boxes keep it.
        aria-disabled={pending || undefined}
        aria-busy={pending || undefined}
        disabled={describedBy !== undefined}
        aria-describedby={describedBy}
        // While saved its list does not open, by pointer or key, so no pick snaps back unsaid.
        onMouseDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (pending && event.key !== "Tab") event.preventDefault();
        }}
        onChange={(picked) => {
          if (!pending) onChange(picked);
        }}
      >
        {unset !== undefined && (
          <option value="" disabled>
            {unset}
          </option>
        )}
        {selectOptions(options)}
      </Select>
      {error && <ErrorMessage error={error} />}
    </div>
  );
}

/** The rules, each a row to edit in place, with Add rule beside the heading, or in place of none. */
function RuleList({
  rules,
  clients,
  projects,
  places,
  session,
}: {
  rules: Rule[];
  clients: ClientName[];
  projects: ProjectName[];
  places: ChipOption[];
  session: Session;
}) {
  const [adding, setAdding] = useState(false);
  // A removed rule's row unmounts with its dialog, so the list, which stays, places focus: on the
  // next rule the reader may edit, else the one before, else Add rule (D-1).
  const focusOn = useFocusOn();
  const editable = rules.filter((r) => writes(session, r)).map((r) => ({ id: r.rule_id }));
  const focusAfter = (ruleId: string) => {
    const next = nextRow(editable, new Set([ruleId]));
    return next ? editOf(next.id) : ADD_RULE;
  };
  // One dialog, its trigger in the header once there are rules, else beside the empty sentence.
  const add = (
    <FormDialog
      open={adding}
      onOpenChange={setAdding}
      title="Add a rule"
      size="lg"
      finalFocus={() => document.getElementById(ADD_RULE)}
      trigger={
        <Button id={ADD_RULE} variant="outline" size="sm" touch>
          <PlusIcon aria-hidden />
          Add rule
        </Button>
      }
    >
      <RuleForm
        places={places}
        clients={clients}
        projects={projects}
        onDone={() => setAdding(false)}
      />
    </FormDialog>
  );
  return (
    <Section title="Rules" actions={rules.length > 0 && add}>
      <p className="text-sm text-pretty text-muted-foreground">
        A rule allows, drafts, or refuses operations through a channel. Where several match, the
        strictest decides.
      </p>
      {rules.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
          <p className="text-sm text-muted-foreground">
            No rules. The tiers decide: safe internal writes act, the rest wait as drafts.
          </p>
          {add}
        </div>
      )}
      {rules.length > 0 && (
        <ListGroup name="Rules" layout="plain">
          {rules.map((rule) => (
            <RuleRow
              key={rule.rule_id}
              rule={rule}
              clients={clients}
              projects={projects}
              places={places}
              editable={writes(session, rule)}
              onGone={() => focusOn(focusAfter(rule.rule_id))}
            />
          ))}
        </ListGroup>
      )}
    </Section>
  );
}

/**
 * One rule: its name, then what it does as a sentence and where it is set, the Project by name.
 * Pressing it, or Edit in its menu, opens it in a dialog, saved as a new version; Remove asks first
 * in a dialog and ends it. Each returns focus to the rule; once Remove takes it away, `onGone` hands
 * focus on.
 */
function RuleRow({
  rule,
  clients,
  projects,
  places,
  editable,
  onGone,
}: {
  rule: Rule;
  clients: ClientName[];
  projects: ProjectName[];
  places: ChipOption[];
  editable: boolean;
  onGone: () => void;
}) {
  const offline = useOfflineReason();
  const [editing, setEditing] = useState(false);
  // The rule as the edit opened on it, its content and its version together: kept with the typing
  // through Escape, let go once saved or discarded, since the dialog stays mounted between opens, so
  // a newer version read meanwhile never shows under an edit based on the older one (R1-6).
  const [opened, setOpened] = useState<Rule | null>(null);
  const openEdit = () => {
    setOpened((kept) => kept ?? rule);
    setEditing(true);
  };
  const shown = opened ?? rule;
  const [confirming, setConfirming] = useState(false);
  const remove = useWrite("remove-permission-rule", { invalidates });
  const edit = editOf(rule.rule_id);
  const back = () => document.getElementById(edit) ?? document.getElementById(ADD_RULE);
  const lines = (
    <>
      <span className="block font-medium">{rule.name}</span>
      <span className="block text-sm text-muted-foreground">
        {ruleSentence(rule, clients)} · {ruleLayerWords(rule, projects)}
      </span>
    </>
  );
  return (
    <ListRow layout="plain" render={<li />} className="group/row flex-col items-stretch gap-2">
      <div className="flex w-full items-center gap-3">
        {editable ? (
          <button
            id={edit}
            type="button"
            className="min-w-0 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
            onClick={openEdit}
          >
            <span className="sr-only">Edit </span>
            {lines}
          </button>
        ) : (
          <span className="min-w-0 flex-1">{lines}</span>
        )}
        {editable && (
          <ActionsMenu
            label={`Actions for ${rule.name}`}
            onRow
            actions={[
              { label: "Edit", run: openEdit, opens: true },
              { label: "Remove", run: () => setConfirming(true), opens: true, destructive: true },
            ]}
          />
        )}
      </div>
      {editable && (
        <FormDialog
          open={editing}
          onOpenChange={setEditing}
          title={`Edit ${shown.name}`}
          description="Saving makes a new version. Acts the rule decided keep naming the version they used."
          size="lg"
          finalFocus={back}
        >
          <RuleForm
            rule={shown}
            places={places}
            clients={clients}
            projects={projects}
            onDone={() => {
              setEditing(false);
              setOpened(null);
            }}
            onDiscard={() => setOpened(null)}
          />
        </FormDialog>
      )}
      <ConfirmDialog
        open={confirming}
        title={`Remove ${rule.name}?`}
        text={`Remove ${rule.name}. Acts it decided keep naming this version.`}
        action="Remove rule"
        pending={remove.isPending}
        error={remove.error}
        describedBy={offline}
        finalFocus={back}
        onConfirm={() =>
          remove
            .mutateAsync({ rule_id: rule.rule_id })
            .then(() => {
              setConfirming(false);
              onGone();
            })
            .catch(() => {})
        }
        onCancel={() => {
          remove.reset();
          setConfirming(false);
        }}
      />
    </ListRow>
  );
}

const effectChoices = [
  ["deny", "Refuse"],
  ["draft", "Draft for a person to send"],
  ["act", "Allow"],
] as const;
const expectChoices = [
  ["deny", "Is refused"],
  ["draft", "Is drafted"],
  ["act", "Acts"],
] as const;

/**
 * Add rule, or a rule's new version: its name, what it does, its operations from the registry and
 * its channels, each found by typing, where it is set, which a version keeps, and its examples, the
 * first following the rule until the reader changes it. The server checks each example against
 * every rule in force on save; one that gets another effect shows its sentence under it.
 */
function RuleForm({
  rule,
  places,
  clients,
  projects,
  onDone,
  onDiscard,
}: {
  rule?: Rule;
  places: ChipOption[];
  clients: ClientName[];
  projects: ProjectName[];
  onDone: () => void;
  /** Cancel discarded the typing. */
  onDiscard?: () => void;
}) {
  const id = useId();
  const save = useWrite("save-permission-rule", { invalidates });
  const round = useRoundKey();
  const form = useForm({
    defaultValues: ruleDraft(rule, places[0]?.value ?? "person"),
    onSubmit: ({ value }) =>
      round
        .send((key) => save.mutateAsync(ruleInput(value, rule), key))
        .then(() => {
          form.reset();
          onDone();
        }),
  });
  const draft = useStore(form.store, (s) => s.values);
  const examples = examplesOf(draft);
  const { problems, unshown } = useProblems(save.error, [
    ["name", `${id}-name`],
    ["effect", `${id}-effect`],
    ["operations", `${id}-operations`],
    ["channels", `${id}-channels`],
    ["project_id", `${id}-place`],
    ...examples.flatMap((_, i): [string, string][] => [
      [`examples.${i}.operation`, `${id}-example-${i}-operation`],
      [`examples.${i}.expect`, `${id}-example-${i}-expect`],
    ]),
  ]);
  const placeOptions = rule
    ? [{ value: draft.place, label: ruleLayerWords(rule, projects) }]
    : places;
  return (
    <DialogForm
      form={{
        handleSubmit: () => form.handleSubmit(),
        reset: () => {
          form.reset();
          onDiscard?.();
        },
      }}
      label={rule ? `Edit ${rule.name}` : "Add a rule"}
      act={rule ? "Save rule" : "Add rule"}
      pending={save.isPending}
      error={unshown}
    >
      <form.Field name="name">
        {(field) => (
          <TextField
            id={`${id}-name`}
            label="Name"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            problem={problems.name}
            aria-required
            autoFocus
          />
        )}
      </form.Field>
      <div className="grid gap-4 md:grid-cols-2">
        <form.Field name="effect">
          {(field) => (
            <Select
              id={`${id}-effect`}
              label="Does"
              value={field.state.value}
              onChange={(v) => field.handleChange(v as RuleDraft["effect"])}
              problem={problems.effect}
            >
              {selectOptions(effectChoices)}
            </Select>
          )}
        </form.Field>
        <form.Field name="place">
          {(field) => (
            <Select
              id={`${id}-place`}
              label="Where"
              value={field.state.value}
              disabled={rule !== undefined}
              onChange={field.handleChange}
              problem={problems.project_id}
            >
              {selectOptions(placeOptions.map((p) => [p.value, p.label] as const))}
            </Select>
          )}
        </form.Field>
      </div>
      <form.Field name="operations">
        {(field) => (
          <ChipPicker
            id={`${id}-operations`}
            label="Operations"
            options={writeOperations()}
            value={field.state.value}
            onChange={field.handleChange}
            problem={problems.operations}
          />
        )}
      </form.Field>
      <form.Field name="channels">
        {(field) => (
          <ChipPicker
            id={`${id}-channels`}
            label="Through, or any client when none is chosen"
            options={channelOptions(clients)}
            value={field.state.value}
            onChange={field.handleChange}
            problem={problems.channels}
          />
        )}
      </form.Field>
      <form.Field name="examples">
        {(field) => (
          <Examples
            id={id}
            examples={examples}
            operations={draft.operations}
            clients={clients}
            problems={problems}
            onChange={field.handleChange}
          />
        )}
      </form.Field>
    </DialogForm>
  );
}

/**
 * A rule's examples, each an operation through a channel and the effect it should get, as Codex's
 * rules carry `match` examples; at least one, the first following the rule until changed.
 */
function Examples({
  id,
  examples,
  operations,
  clients,
  problems,
  onChange,
}: {
  id: string;
  examples: RuleExample[];
  operations: string[];
  clients: ClientName[];
  problems: Record<string, string | undefined>;
  onChange: (examples: RuleExample[]) => void;
}) {
  const named = operations.filter((o) => o !== "*" && !o.startsWith("group:"));
  const opOptions = (current: string) =>
    (named.length ? [...new Set([...named, current])] : writeOperations().map((o) => o.value))
      .filter((o) => o !== "")
      .map((o) => [o, ruleOperationWords(o)] as const);
  const set = (i: number, change: Partial<RuleExample>) =>
    onChange(examples.map((e, at) => (at === i ? { ...e, ...change } : e)));
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-sm font-medium">Examples</legend>
      <p className="text-sm text-muted-foreground">
        {examples.length
          ? "Saving checks that each gets what it says, with every rule in force."
          : "Choose an operation, and an example of it follows."}
      </p>
      {examples.map((example, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: an example has no id of its own; its place is what the server's problem names
          key={i}
          className="grid items-start gap-2 md:grid-cols-3"
        >
          <Select
            id={`${id}-example-${i}-operation`}
            label={`Example ${i + 1}`}
            value={example.operation}
            onChange={(operation) => set(i, { operation })}
            problem={problems[`examples.${i}.operation`]}
          >
            {selectOptions(opOptions(example.operation))}
          </Select>
          <Select
            id={`${id}-example-${i}-channel`}
            label="Through"
            value={example.channel}
            onChange={(channel) => set(i, { channel })}
          >
            {selectOptions(channelOptions(clients).map((o) => [o.value, o.label] as const))}
          </Select>
          <Select
            id={`${id}-example-${i}-expect`}
            label="Should"
            value={example.expect}
            onChange={(expect) => set(i, { expect: expect as RuleExample["expect"] })}
            problem={problems[`examples.${i}.expect`]}
          >
            {selectOptions(expectChoices)}
          </Select>
        </div>
      ))}
      {examples.length > 0 && (
        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="sm"
            touch
            onClick={() => onChange([...examples, examples.at(-1) as RuleExample])}
          >
            Add example
          </Button>
          {examples.length > 1 && (
            <Button variant="ghost" size="sm" touch onClick={() => onChange(examples.slice(0, -1))}>
              Remove the last example
            </Button>
          )}
        </div>
      )}
    </fieldset>
  );
}

/** An operation of the registry's writes, found by typing its words. */
function OperationPicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (operation: string) => void;
}) {
  const options = writeOperations();
  const chosen = options.find((o) => o.value === value) ?? null;
  return (
    <Field>
      <FieldLabel htmlFor={id}>Operation</FieldLabel>
      <Combobox
        items={options}
        value={chosen}
        autoHighlight
        onValueChange={(next: ChipOption | null) => next && onChange(next.value)}
        itemToStringLabel={(o: ChipOption) => o.label}
        isItemEqualToValue={(a: ChipOption, b: ChipOption) => a.value === b.value}
      >
        <ComboboxInput
          id={id}
          label="Operation"
          showTrigger={false}
          onKeyDown={passEscapeWhenClosed}
          className="w-full pointer-coarse:h-11"
        />
        <ComboboxContent>
          <ComboboxEmpty>No operation matches.</ComboboxEmpty>
          <ComboboxList aria-label="Operation">
            {(o: ChipOption) => (
              <ComboboxItem key={o.value} value={o}>
                {o.label}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </Field>
  );
}

/**
 * What one operation through one channel gets in one Project and Process, the inputs a real call
 * has, as GitHub's ruleset evaluation runs against a chosen repository: the first Project the reader
 * manages unless they choose, and the rule that decides by its name.
 */
function Explain({
  rules,
  clients,
  projects,
  managed,
}: {
  rules: Rule[];
  clients: ClientName[];
  projects: ProjectName[];
  managed: ProjectName[];
}) {
  const id = useId();
  const [operation, setOperation] = useState("create-comment");
  const [channel, setChannel] = useState("mcp");
  const [projectId, setProjectId] = useState(managed[0]?.id ?? projects[0]?.id ?? "");
  const [process, setProcess] = useState("");
  const processes = useQuery({ ...processList(projectId), enabled: projectId !== "" });
  const input = {
    operation,
    channel,
    ...(projectId ? { project_id: projectId } : {}),
    ...(process ? { process } : {}),
  };
  const answer = useQuery({
    queryKey: keys.explain(input),
    staleTime: readFreshness.explain.ms,
    queryFn: ({ signal }) => apiFetch("explain-permission", input, { signal }),
  });
  return (
    <Section title="Check an operation">
      <p className="text-sm text-pretty text-muted-foreground">
        What a call would get, decided by the same code as a real one.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <OperationPicker id={`${id}-operation`} value={operation} onChange={setOperation} />
        <Select id={`${id}-channel`} label="Through" value={channel} onChange={setChannel}>
          {selectOptions(channelOptions(clients).map((o) => [o.value, o.label] as const))}
        </Select>
        <Select
          id={`${id}-project`}
          label="Project"
          value={projectId}
          onChange={(next) => {
            setProjectId(next);
            setProcess("");
          }}
        >
          {selectOptions([["", "No project"], ...projects.map((p) => [p.id, p.name] as const)])}
        </Select>
        <Select
          id={`${id}-process`}
          label="Process"
          value={process}
          disabled={projectId === ""}
          onChange={setProcess}
        >
          {selectOptions([
            ["", "Any process"],
            ...(processes.data?.items ?? []).map((p) => [p.slug, p.name] as const),
          ])}
        </Select>
      </div>
      <p role="status" className="text-sm">
        {answer.data ? explainSentence(answer.data, operation, rules) : ""}
      </p>
      {answer.error && <ErrorMessage error={answer.error} />}
    </Section>
  );
}
