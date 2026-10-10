import type { DelegationRow } from "@ofrecord/schemas";
import { delegableKinds } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { Item } from "@ofrecord/ui/components/item";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { Check, Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useFocusOn } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { heldIn, mayRun, useSession } from "@/lib/session";
import { delegationList, memberList, projectList, useActorNames } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

const rowId = (id: string) => `delegation-${id}`;
const invalidates = [keys.lists("delegations"), keys.lists("assignments"), keys.everyCase()];

/**
 * Delegations (docs/client-architecture.md, Settings): the reader's own, made or held, and every
 * one of a project where they manage assignments, each in the server's sentence; Delegate in the
 * header opens the form, and Revoke ends one the reader may end. Each write shows pending on its
 * control, then the list as read again, and the server's refusal where it was asked.
 */
export function DelegationsPage() {
  const session = useSession();
  const delegations = useSuspenseQuery(delegationList).data.items;
  const open = useSuspenseQuery(projectList).data.items.filter(
    (p) => !p.archived_at && mayRun(session, "delegate", p.id),
  );
  const [delegating, setDelegating] = useState(false);
  const delegateButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    setDelegating(false);
    delegateButton.current?.focus();
  };
  const focusOn = useFocusOn();
  const { itemProps } = useListNavigation(
    delegations.map((d) => d.id),
    (id) => document.getElementById(rowId(id))?.querySelector("button")?.focus(),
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
          onDone={(id) => {
            setDelegating(false);
            focusOn(rowId(id));
          }}
          onCancel={close}
        />
      )}
      {delegations.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No delegations. Delegate your decisions while you are away.
        </p>
      ) : (
        <ul aria-label="Delegations" className="-mx-3 flex flex-col">
          {delegations.map((d) => (
            <DelegationItem key={d.id} delegation={d} item={itemProps(d.id)} />
          ))}
        </ul>
      )}
    </SettingsLayout>
  );
}

/**
 * One delegation in the server's sentence, then its project when the reader sees several, muted
 * once it no longer holds or waits to, with Revoke, after which the row keeps focus.
 */
function DelegationItem({
  delegation,
  item,
}: {
  delegation: DelegationRow;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const offline = useOfflineReason();
  const revoke = useWrite("revoke-delegation", { invalidates });
  const focusOn = useFocusOn();
  const projects = useSuspenseQuery(projectList).data.items;
  const project = projects.length > 1 && projects.find((p) => p.id === delegation.project_id);
  const nameOf = useActorNames();
  const from = delegation.from_actor_id;
  const whose = from === useSession().actor.id ? "your" : `${nameOf(from) ?? "Unknown"}'s`;
  const past = delegation.standing === "ended" || delegation.standing === "revoked";
  return (
    <Item
      render={<li />}
      id={rowId(delegation.id)}
      {...item}
      className="flex-col items-start gap-1 hover:bg-muted/50 data-[active]:bg-muted"
    >
      <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
        <span className={`min-w-0 flex-1 text-pretty ${past ? "text-muted-foreground" : ""}`}>
          {delegation.text}
          {project && <span className="text-muted-foreground"> · {project.name}</span>}
        </span>
        {delegation.may_revoke && (
          <CommandButton
            variant="ghost"
            size="xs"
            aria-label={`Revoke ${whose} delegation to ${nameOf(delegation.to_actor_id) ?? "Unknown"}`}
            aria-describedby={offline}
            pending={revoke.isPending}
            onClick={() =>
              revoke
                .mutateAsync({ project_id: delegation.project_id, delegation_id: delegation.id })
                .then(() => focusOn(rowId(delegation.id)))
                .catch(() => {})
            }
            touch
            className="text-muted-foreground"
          >
            Revoke
          </CommandButton>
        )}
      </div>
      {revoke.error && <ErrorMessage error={revoke.error} />}
    </Item>
  );
}

/**
 * Delegates decisions: in which project, from whom (the reader, or anyone where they manage
 * assignments), to whom, which kinds, and the day it ends. The server checks everything; the
 * problems it names show at their fields, with focus on the first.
 */
function DelegateForm({
  projects,
  onDone,
  onCancel,
}: {
  projects: { id: string; name: string }[];
  onDone: (id: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const session = useSession();
  const offline = useOfflineReason();
  const members = useSuspenseQuery(memberList).data.items.filter((m) => m.status === "active");
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [from, setFrom] = useState(session.actor.id);
  const [chosen, setChosen] = useState<(typeof delegableKinds)[number][]>([]);
  const write = useWrite("delegate", { invalidates });
  const { problems, unshown } = useProblems(write.error, [
    ["to_actor_id", `${id}-to`],
    ["requirement_kinds", `${id}-kinds`],
    ["ends_at", `${id}-ends`],
  ]);
  // Whoever manages the project's assignments delegates for anyone.
  const manages = heldIn(session, projectId).has("project.assignments.manage");
  const names = members
    .map((m) => [m.actor_id, m.display_name] as const)
    .sort((a, b) => a[1].localeCompare(b[1]));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const until = String(data.get("until") ?? "");
    write.mutate(
      {
        project_id: projectId,
        ...(from !== session.actor.id ? { from_actor_id: from } : {}),
        to_actor_id: String(data.get("to_actor_id") ?? ""),
        requirement_kinds: chosen,
        // It holds through the day chosen, to the next midnight UTC, as a deadline's day does.
        ends_at: until ? new Date(Date.parse(until) + 86_400_000).toISOString() : "",
      },
      { onSuccess: (made) => onDone(made.id) },
    );
  };
  return (
    // The server alone checks what was typed.
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => event.key === "Escape" && onCancel()}
      aria-label="Delegate decisions"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-3 md:flex-row">
        {projects.length > 1 && (
          <Select
            id={`${id}-project`}
            label="Project"
            className="md:flex-1"
            value={projectId}
            onChange={setProjectId}
          >
            {selectOptions(projects.map((p) => [p.id, p.name]))}
          </Select>
        )}
        {manages && (
          <Select
            id={`${id}-from`}
            label="From"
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
      <TextField
        id={`${id}-ends`}
        name="until"
        label="Until"
        type="date"
        problem={problems.ends_at}
        aria-required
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
