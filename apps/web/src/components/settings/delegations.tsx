import { delegableKinds } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, useId, useRef, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { Check, Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { ListGroup, ListRow } from "@/components/list-rows";
import { openMenu, RowMenu } from "@/components/row-menu";
import { useListNavigation } from "@/hooks/use-list-navigation";
import {
  delegationFields,
  delegationGroups,
  type ShownDelegation,
  undoDelegation,
} from "@/lib/delegations";
import { useFocusOn } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { heldIn, mayRun, useSession } from "@/lib/session";
import { delegationList, memberList, projectList, useActorNames } from "@/lib/tables";
import { useUndoableWrite, useWrite } from "@/lib/writes";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useAskedToOpen,
  useOfflineReason,
  useSectionAction,
} from "./settings-layout";

const rowId = (id: string) => `delegation-${id}`;
const invalidates = [
  keys.lists("delegations"),
  keys.lists("assignments"),
  keys.lists("members"),
  keys.everyCase(),
];
/** "All my projects" in the project select: one delegation in each, made and revoked together. */
const ALL = "all";

/**
 * Delegations (docs/client-architecture.md, Settings): the reader's own, made or held, and every
 * one of a project where they manage assignments, each in the server's sentence, those made
 * together across projects as one row (wave 7, SA-6); Delegate in the header opens the form, which
 * plans one ahead and covers all the reader's projects; Revoke, in a row's menu, ends one, said in
 * a toast with Undo, which delegates the rest of its time again.
 */
export function DelegationsPage() {
  const session = useSession();
  const delegations = useSuspenseQuery(delegationList).data.items;
  const projects = useSuspenseQuery(projectList).data.items;
  const open = projects.filter((p) => !p.archived_at && mayRun(session, "delegate", p.id));
  const rows = delegationGroups(delegations, projects);
  const [delegating, setDelegating] = useAskedToOpen(open.length > 0);
  // Set yourself away opens the form on All my projects, every kind ticked.
  const [away] = useAskedToOpen(open.length > 0, "away");
  useSectionAction("Delegations", open.length > 0, () => setDelegating(true));
  const delegateButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    setDelegating(false);
    delegateButton.current?.focus();
  };
  const focusOn = useFocusOn();
  const { itemProps } = useListNavigation(
    rows.map((d) => d.id),
    // Enter opens the row's menu, never its first control (wave 7, SA-1).
    (id) => openMenu(document.getElementById(rowId(id))),
    false,
    { primary: true },
  );
  return (
    <SettingsLayout
      section="Delegations"
      actions={
        open.length > 0 && (
          <Button
            ref={delegateButton}
            variant="outline"
            touch
            aria-expanded={delegating}
            aria-keyshortcuts={SECTION_ACTION_KEY.aria}
            onClick={() => setDelegating(true)}
          >
            Delegate
          </Button>
        )
      }
    >
      {delegating && (
        <DelegateForm
          projects={open}
          everywhere={away}
          onDone={(id) => {
            setDelegating(false);
            focusOn(`${rowId(id)}-row`);
          }}
          onCancel={close}
        />
      )}
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No delegations. Delegate your decisions while you are away.
        </p>
      ) : (
        <ListGroup name="Delegations" layout="plain">
          {rows.map((d) => (
            <DelegationItem key={d.id} shown={d} item={itemProps(d.id)} />
          ))}
        </ListGroup>
      )}
    </SettingsLayout>
  );
}

/**
 * One delegation, or several made together, in the server's sentence, then its projects when the
 * reader sees several, muted once it no longer holds or waits to; Revoke in its menu.
 */
function DelegationItem({
  shown,
  item,
}: {
  shown: ShownDelegation;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const { delegation, projectNames } = shown;
  const nameOf = useActorNames();
  const offline = useOfflineReason();
  const from = delegation.from_actor_id;
  const whose = from === useSession().actor.id ? "your" : `${nameOf(from) ?? "Unknown"}'s`;
  const past = delegation.standing === "ended" || delegation.standing === "revoked";
  const object = `${whose} delegation to ${nameOf(delegation.to_actor_id) ?? "Unknown"}`;
  const label = `Revoke ${object}`;
  const revoke = useUndoableWrite("revoke-delegation", {
    invalidates,
    undo: () => undoDelegation(shown, `Revoked ${object}`),
  });
  const actions = delegation.may_revoke
    ? [
        {
          id: "revoke-delegation",
          label,
          scope: "row" as const,
          kind: "soft" as const,
          enabled: !offline && !revoke.isPending,
          disabledReason: OFFLINE_REASON,
          run: () =>
            revoke
              .mutateAsync({ project_id: delegation.project_id, delegation_id: delegation.id })
              .catch(() => {}),
        },
      ]
    : [];
  return (
    <RowMenu
      label={delegation.text}
      actions={actions}
      render={<li id={rowId(shown.id)} className="group/row flex flex-col" />}
    >
      <ListRow layout="plain" id={`${rowId(shown.id)}-row`} {...item} className="items-start gap-2">
        <span className={`min-w-0 flex-1 text-pretty ${past ? "text-muted-foreground" : ""}`}>
          {delegation.text}
          {projectNames.length > 0 && (
            <span className="text-muted-foreground"> · {projectNames.join(", ")}</span>
          )}
        </span>
        {actions.length > 0 && (
          <ActionsMenu
            label={`Actions for ${whose} delegation`}
            onRow
            actions={[
              {
                label: "Revoke",
                run: () => void actions[0]?.run(),
                disabledReason: offline ? OFFLINE_REASON : undefined,
              },
            ]}
          />
        )}
      </ListRow>
      {revoke.error && (
        <div className="px-3 pb-2">
          <ErrorMessage error={revoke.error} />
        </div>
      )}
    </RowMenu>
  );
}

/**
 * Delegates decisions: in which project, or all the reader's at once; from whom (the reader, or
 * anyone where they manage assignments); to whom; which kinds; from which day, today unless
 * planned ahead; the day it ends; and why, for the record. The server checks everything; the
 * problems it names show at their fields, with focus on the first.
 */
export function DelegateForm({
  projects,
  everywhere = false,
  onDone,
  onCancel,
}: {
  projects: { id: string; name: string }[];
  /** Opens on All my projects, as the user menu's Set yourself away does. */
  everywhere?: boolean;
  onDone: (id: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const session = useSession();
  const offline = useOfflineReason();
  const members = useSuspenseQuery(memberList).data.items.filter((m) => m.status === "active");
  const [where, setWhere] = useState(
    everywhere && projects.length > 1 ? ALL : (projects[0]?.id ?? ""),
  );
  const all = where === ALL;
  const [from, setFrom] = useState(session.actor.id);
  const [chosen, setChosen] = useState<(typeof delegableKinds)[number][]>(
    everywhere ? [...delegableKinds] : [],
  );
  const one = useWrite("delegate", { invalidates });
  const across = useWrite("delegate-across-projects", { invalidates });
  const write = all ? across : one;
  const { problems, unshown } = useProblems(write.error, [
    ["to_actor_id", `${id}-to`],
    ["requirement_kinds", `${id}-kinds`],
    ["starts_at", `${id}-starts`],
    ["ends_at", `${id}-ends`],
    ["reason", `${id}-reason`],
    ["project_ids", `${id}-project`],
  ]);
  // Whoever manages the project's assignments delegates for anyone; across projects, for themselves.
  const manages = !all && heldIn(session, where).has("project.assignments.manage");
  const names = members
    .map((m) => [m.actor_id, m.display_name] as const)
    .sort((a, b) => a[1].localeCompare(b[1]));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const common = delegationFields(new FormData(event.currentTarget), {
      from: manages && from !== session.actor.id ? from : undefined,
      kinds: chosen,
    });
    if (all)
      across.mutate(
        { project_ids: projects.map((p) => p.id), ...common },
        // Made together, the row is the group's.
        {
          onSuccess: (made) => made.items[0] && onDone(made.items[0].group_id ?? made.items[0].id),
        },
      );
    else one.mutate({ project_id: where, ...common }, { onSuccess: (made) => onDone(made.id) });
  };
  return (
    // The server alone checks what was typed.
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => event.key === "Escape" && onCancel()}
      aria-label="Delegate decisions"
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <div className="flex flex-col gap-3 md:flex-row">
        {projects.length > 1 && (
          <Select
            id={`${id}-project`}
            label="Project"
            problem={problems.project_ids}
            className="md:flex-1"
            value={where}
            onChange={setWhere}
          >
            <NativeSelectOption value={ALL}>All my projects ({projects.length})</NativeSelectOption>
            {selectOptions(projects.map((p) => [p.id, p.name]))}
          </Select>
        )}
        {manages && (
          <Select
            id={`${id}-from`}
            label="Whose decisions"
            className="md:flex-1"
            value={from}
            onChange={setFrom}
          >
            {selectOptions(names)}
          </Select>
        )}
        <Select
          id={`${id}-to`}
          label="To"
          problem={problems.to_actor_id}
          className="md:flex-1"
          name="to_actor_id"
          defaultValue=""
          aria-required
          autoFocus
        >
          {selectOptions([["", "Choose a member"], ...names.filter(([actor]) => actor !== from)])}
        </Select>
      </div>
      <fieldset
        id={`${id}-kinds`}
        tabIndex={-1}
        aria-describedby={problems.requirement_kinds ? `${id}-kinds-error` : undefined}
        className="flex flex-col gap-1 outline-none"
      >
        <legend className="mb-1 text-sm font-medium">Decisions on</legend>
        <div className="flex flex-col md:flex-row md:gap-4">
          {delegableKinds.map((kind) => (
            <Check
              key={kind}
              id={`${id}-${kind}`}
              label={`${kind.charAt(0).toUpperCase()}${kind.slice(1)}s`}
              checked={chosen.includes(kind)}
              onChange={(on) =>
                setChosen((was) => (on ? [...was, kind] : was.filter((k) => k !== kind)))
              }
            />
          ))}
        </div>
        <FieldProblem id={`${id}-kinds`} problem={problems.requirement_kinds} />
      </fieldset>
      <div className="flex flex-col gap-3 md:flex-row">
        <TextField
          id={`${id}-starts`}
          name="starts"
          label="Starting"
          type="date"
          description="Today when left empty."
          problem={problems.starts_at}
        />
        <TextField
          id={`${id}-ends`}
          name="until"
          label="Until"
          type="date"
          problem={problems.ends_at}
          aria-required
        />
      </div>
      <TextField
        id={`${id}-reason`}
        name="reason"
        label="Reason (optional)"
        placeholder="Annual leave"
        description="Kept in the audit log with who delegated and when."
        problem={problems.reason}
      />
      {unshown && <ErrorMessage error={unshown} />}
      <div className="flex gap-2">
        <CommandButton type="submit" touch pending={write.isPending} aria-describedby={offline}>
          Delegate
        </CommandButton>
        <Button variant="ghost" touch onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
