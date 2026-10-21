import { delegableKinds } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { useForm, useStore } from "@tanstack/react-form";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { Check, Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { cannotDelegateTo, delegationFields, delegationReads } from "@/lib/delegations";
import { heldIn, useSession } from "@/lib/session";
import { grantList, memberList, roleList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

type Kind = (typeof delegableKinds)[number];

/** The reader's own time zone, as their browser reports it, in which they name their days. */
const ownZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Delegates decisions (wave 7, SA-6): in which projects, each ticked, the reader's own where one
 * of them the chosen delegate cannot act in shown unticked with why, as ServiceNow's delegate
 * covers what the person picks; from whom (the reader, or, in one project, anyone where they
 * manage assignments); to whom; which kinds; from which day, today unless planned ahead; the day it
 * ends, both days in the reader's own time zone; and why, for the record. Several projects are one
 * group, made all or none and revoked together. The server checks everything again; the problems
 * it names show at their fields, with focus on the first.
 */
export function DelegateForm({
  projects,
  everywhere = false,
  onDone,
  onCancel,
}: {
  projects: { id: string; name: string }[];
  /** Opens on every project and kind, as the user menu's Set yourself away does. */
  everywhere?: boolean;
  onDone: (id: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const session = useSession();
  const offline = useOfflineReason();
  const directory = {
    members: useSuspenseQuery(memberList).data.items,
    grants: useSuspenseQuery(grantList).data.items,
    roles: useSuspenseQuery(roleList).data.items,
  };
  const active = directory.members.filter((m) => m.status === "active");
  const [noProject, setNoProject] = useState(false);
  const one = useWrite("delegate", { invalidates: delegationReads });
  const across = useWrite("delegate-across-projects", { invalidates: delegationReads });
  const form = useForm({
    defaultValues: {
      to: "",
      from: session.actor.id,
      projects: everywhere ? projects.map((p) => p.id) : projects.slice(0, 1).map((p) => p.id),
      kinds: (everywhere ? [...delegableKinds] : []) as Kind[],
      starts: "",
      until: "",
      reason: "",
    },
    onSubmit: ({ value }) => send(value),
  });
  const values = useStore(form.store, (s) => s.values);
  const why = (project: { id: string; name: string }) =>
    values.to ? cannotDelegateTo(values.to, project, directory) : undefined;
  // With one project there is no choice to make: the server says why the delegate cannot act there.
  const chosenOf = (ticked: string[]) =>
    projects.length === 1
      ? projects.map((p) => p.id)
      : projects.filter((p) => ticked.includes(p.id) && !why(p)).map((p) => p.id);
  const chosen = chosenOf(values.projects);
  const write = chosen.length > 1 ? across : one;
  const { problems, unshown } = useProblems(write.error, [
    ["to_actor_id", `${id}-to`],
    ["requirement_kinds", `${id}-kinds`],
    ["starts_at", `${id}-starts`],
    ["ends_at", `${id}-ends`],
    ["reason", `${id}-reason`],
    ["project_ids", `${id}-projects`],
  ]);
  // Whoever manages a project's assignments delegates there for anyone; across projects, for themselves.
  const [only] = chosen;
  const manages =
    chosen.length === 1 &&
    only !== undefined &&
    heldIn(session, only).has("project.assignments.manage");
  const names = active
    .map((m) => [m.actor_id, m.display_name] as const)
    .sort((a, b) => a[1].localeCompare(b[1]));
  function send(value: typeof values) {
    const ids = chosenOf(value.projects);
    if (ids.length === 0) {
      setNoProject(true);
      document.getElementById(`${id}-projects`)?.focus();
      return;
    }
    setNoProject(false);
    const common = delegationFields(value, {
      from: manages && value.from !== session.actor.id ? value.from : undefined,
      kinds: value.kinds,
      timeZone: ownZone(),
    });
    if (ids.length > 1)
      across.mutate(
        { project_ids: ids, ...common },
        // Made together, the row is the group's.
        {
          onSuccess: (made) => made.items[0] && onDone(made.items[0].group_id ?? made.items[0].id),
        },
      );
    else
      one.mutate({ project_id: ids[0] ?? "", ...common }, { onSuccess: (made) => onDone(made.id) });
  }
  const projectsProblem = noProject ? "Choose at least one project." : problems.project_ids;
  return (
    // The server alone checks what was typed.
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
      onKeyDown={(event) => event.key === "Escape" && onCancel()}
      aria-label="Delegate decisions"
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <div className="flex flex-col gap-3 md:flex-row">
        {manages && (
          <form.Field name="from">
            {(field) => (
              <Select
                id={`${id}-from`}
                label="Whose decisions"
                className="md:flex-1"
                value={field.state.value}
                onChange={field.handleChange}
              >
                {selectOptions(names)}
              </Select>
            )}
          </form.Field>
        )}
        <form.Field name="to">
          {(field) => (
            <Select
              id={`${id}-to`}
              label="To"
              problem={problems.to_actor_id}
              className="md:flex-1"
              value={field.state.value}
              onChange={field.handleChange}
              aria-required
              autoFocus
            >
              {selectOptions([
                ["", "Choose a member"],
                ...names.filter(([actor]) => actor !== values.from),
              ])}
            </Select>
          )}
        </form.Field>
      </div>
      {projects.length > 1 && (
        <fieldset
          id={`${id}-projects`}
          tabIndex={-1}
          aria-describedby={projectsProblem ? `${id}-projects-error` : undefined}
          className="flex flex-col gap-1 outline-none"
        >
          <legend className="mb-1 text-sm font-medium">Projects</legend>
          <form.Field name="projects">
            {(field) =>
              projects.map((p) => {
                const cannot = why(p);
                const was = field.state.value;
                return (
                  <Check
                    key={p.id}
                    id={`${id}-project-${p.id}`}
                    label={p.name}
                    description={cannot}
                    disabled={cannot !== undefined}
                    checked={was.includes(p.id) && !cannot}
                    onChange={(on) =>
                      field.handleChange(on ? [...was, p.id] : was.filter((x) => x !== p.id))
                    }
                  />
                );
              })
            }
          </form.Field>
          <FieldProblem id={`${id}-projects`} problem={projectsProblem} />
        </fieldset>
      )}
      <fieldset
        id={`${id}-kinds`}
        tabIndex={-1}
        aria-describedby={problems.requirement_kinds ? `${id}-kinds-error` : undefined}
        className="flex flex-col gap-1 outline-none"
      >
        <legend className="mb-1 text-sm font-medium">Decisions on</legend>
        <form.Field name="kinds">
          {(field) => (
            <div className="flex flex-col md:flex-row md:gap-4">
              {delegableKinds.map((kind) => (
                <Check
                  key={kind}
                  id={`${id}-${kind}`}
                  label={`${kind.charAt(0).toUpperCase()}${kind.slice(1)}s`}
                  checked={field.state.value.includes(kind)}
                  onChange={(on) =>
                    field.handleChange(
                      on
                        ? [...field.state.value, kind]
                        : field.state.value.filter((k) => k !== kind),
                    )
                  }
                />
              ))}
            </div>
          )}
        </form.Field>
        <FieldProblem id={`${id}-kinds`} problem={problems.requirement_kinds} />
      </fieldset>
      <div className="flex flex-col gap-3 md:flex-row">
        <form.Field name="starts">
          {(field) => (
            <TextField
              id={`${id}-starts`}
              label="Starting"
              type="date"
              description="Today when left empty. Days are in your own time zone."
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              problem={problems.starts_at}
            />
          )}
        </form.Field>
        <form.Field name="until">
          {(field) => (
            <TextField
              id={`${id}-ends`}
              label="Until"
              type="date"
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              problem={problems.ends_at}
              aria-required
            />
          )}
        </form.Field>
      </div>
      <form.Field name="reason">
        {(field) => (
          <TextField
            id={`${id}-reason`}
            label="Reason (optional)"
            placeholder="Annual leave"
            description="Kept in the audit log with who delegated and when."
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            problem={problems.reason}
          />
        )}
      </form.Field>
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
