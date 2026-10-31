import type { ImpactPolicy, Requirement } from "@ofrecord/schemas";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { fieldId } from "@/components/card-stack";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { Check, Select, selectOptions, TextField } from "@/components/fields";
import {
  type ImpactEffects,
  type ImpactTriggers,
  impactTriggers,
  setRequirementImpact,
} from "@/lib/process-draft";
import {
  attributeList,
  documentTypeList,
  installationList,
  memberList,
  roleList,
} from "@/lib/tables";
import type { Editing } from "./part-card";
import { type Option, ReferencePicker } from "./reference-picker";

// The settings an open requirement holds beyond who decides, when, and on what (wave 7, AUT-X2),
// each closed to its sentence and opened in place, as ServiceNow's approval step sets its approval
// and rejection rules in the step: whom it asks by any policy, its outcomes, the evidence it needs
// before deciding, sign-in and hand-off from the emailed page, and what a change to the case does
// to its decisions. Every value is judged by the server's check, which the rail and card show.

const and = new Intl.ListFormat("en", { type: "conjunction" });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A setting of an open card: its name and its sentence, opened in place into its fields. */
export function Setting({
  id,
  title,
  summary,
  opened = false,
  children,
}: {
  id: string;
  title: string;
  summary: string;
  /** Open as it is drawn, as when a problem the server named sits in it. */
  opened?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(opened);
  // Opened when a problem or a finding arrives in it, so the field it names is in view; never
  // closed but by the reader.
  const [was, setWas] = useState(opened);
  if (opened !== was) {
    setWas(opened);
    if (opened) setOpen(true);
  }
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="flex flex-col gap-3 border-t pt-3 md:col-span-2"
    >
      <DisclosureTrigger>
        <span id={id} className="text-left text-sm">
          <span className="font-medium text-foreground">{title}</span>{" "}
          <span className="text-muted-foreground">· {summary}</span>
        </span>
      </DisclosureTrigger>
      <CollapsibleContent className="grid gap-4 md:grid-cols-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

// Who is asked ---------------------------------------------------------------------------------

type Policy = Requirement["assignment"];
type PolicyKind = "role" | "members" | "partyAttribute" | "app";
const policyKind = (p: Policy): PolicyKind =>
  "members" in p
    ? "members"
    : "partyAttribute" in p
      ? "partyAttribute"
      : "app" in p
        ? "app"
        : "role";
const policyLabels: Record<PolicyKind, string> = {
  role: "Anyone with a role",
  members: "People by name",
  partyAttribute: "The people invited for a record",
  app: "An app",
};

const emptyOf = (kind: PolicyKind): Policy =>
  kind === "members"
    ? { members: [] }
    : kind === "partyAttribute"
      ? { partyAttribute: "" }
      : kind === "app"
        ? { app: "" }
        : { role: "" };

/** What a policy's choice holds: a role by its name, else its kind's mark. */
const MARK = "#";
const choiceOf = (policy: Policy | undefined) =>
  !policy ? "" : "role" in policy ? policy.role : `${MARK}${policyKind(policy)}`;

/**
 * Whom a requirement, its escalation, or its fallback asks, in one choice as an approver picker
 * offers it: each role by name, then people by name, the people invited for a party attribute, or
 * an app, as `kinds` allow, the last three with their one field; with `none`, no one, by that
 * choice's words.
 */
export function PolicyField<P extends Policy>({
  id,
  label,
  policy,
  kinds,
  none,
  editing,
  problem,
  description,
  onChange,
}: {
  id: string;
  label: string;
  policy: P | undefined;
  /** Said under the select, as who a role asks now is (AU-8). */
  description?: ReactNode;
  kinds: PolicyKind[];
  none?: string;
  editing: Pick<Editing, "objectId" | "processId" | "holders">;
  problem: string | undefined;
  onChange: (policy: P | undefined) => void;
}) {
  const roles = useSuspenseQuery(roleList).data.items.map((r) => r.name);
  const held = editing.holders;
  const chosen = choiceOf(policy);
  const role = policy && "role" in policy ? policy.role : "";
  const choose = (value: string) => {
    if (value.startsWith(MARK)) onChange(emptyOf(value.slice(1) as PolicyKind) as P);
    else if (value === "" && none) onChange(undefined);
    else onChange({ role: value } as P);
  };
  return (
    <>
      <Select
        id={id}
        label={label}
        value={chosen}
        onChange={choose}
        problem={policy && "role" in policy ? problem : undefined}
        description={description}
      >
        {none && <NativeSelectOption value="">{none}</NativeSelectOption>}
        {!none && !chosen && <NativeSelectOption value="">Choose a role</NativeSelectOption>}
        {selectOptions([
          ...roles.map((r): [string, string] => [
            r,
            held && r in held ? roleWithPeople(r, held[r]) : r,
          ]),
          ...keptChoice(role, roles),
          ...kinds
            .filter((k) => k !== "role")
            .map((k): [string, string] => [`${MARK}${k}`, policyLabels[k]]),
        ])}
      </Select>
      {policy && !("role" in policy) && (
        <PolicyValue
          id={id}
          policy={policy}
          editing={editing}
          problem={problem}
          onChange={(p) => onChange(p as P)}
        />
      )}
    </>
  );
}

/**
 * A role as "Who is asked" offers it, with how many people a pool on it asks in the project now
 * (wave 7, AU-8), as ServiceNow names the approvers a choice reaches: "Finance · 2 people",
 * "Viewer · no one".
 */
const roleWithPeople = (role: string, people: readonly string[] | undefined) =>
  `${role} · ${!people?.length ? "no one" : people.length === 1 ? "1 person" : `${people.length} people`}`;

/**
 * Who a role pool asks now, under "Who is asked" as its description (AU-8): "Asked now: Fran
 * Finance, Sam Lee", or that no one holds the role in the project; nothing until the check names the
 * role, or for another policy.
 */
export function askedNow(
  policy: Policy | undefined,
  holders: Record<string, string[]> | undefined,
) {
  if (!policy || !("role" in policy) || !holders || !(policy.role in holders)) return undefined;
  const people = holders[policy.role] ?? [];
  if (!people.length) return `Asked now: no one holds ${policy.role} in this project.`;
  return (
    <>
      Asked now:{" "}
      {people.map((id, i) => (
        <Fragment key={id}>
          {i > 0 && ", "}
          <ActorName id={id} />
        </Fragment>
      ))}
    </>
  );
}

/** The one field of a policy not of a role: its people, its party attribute, or its app. */
function PolicyValue({
  id,
  policy,
  editing,
  problem,
  onChange,
}: {
  id: string;
  policy: Policy;
  editing: Pick<Editing, "objectId" | "processId">;
  problem: string | undefined;
  onChange: (policy: Policy) => void;
}) {
  if ("members" in policy)
    return <MembersValue id={id} policy={policy} problem={problem} onChange={onChange} />;
  if ("partyAttribute" in policy)
    return (
      <PartyValue id={id} policy={policy} editing={editing} problem={problem} onChange={onChange} />
    );
  if ("app" in policy)
    return <AppValue id={id} policy={policy} problem={problem} onChange={onChange} />;
  return null;
}

type ValueProps<P> = {
  id: string;
  policy: P;
  problem: string | undefined;
  onChange: (policy: Policy) => void;
};

/** A choice kept as it was saved, by its key, though nothing offers it now. */
const keptChoice = (value: string, offered: string[]): [string, string][] =>
  value && !offered.includes(value) ? [[value, value]] : [];

function MembersValue({ id, policy, problem, onChange }: ValueProps<{ members: string[] }>) {
  const members = useQuery(memberList).data?.items.filter((m) => m.status !== "removed") ?? [];
  return (
    <ReferencePicker
      id={fieldId(id, "members")}
      label="People"
      problem={problem}
      options={members.map((m): Option => ({ value: m.email, label: m.display_name }))}
      value={policy.members}
      onChange={(chosen) => onChange({ members: chosen })}
    />
  );
}

function PartyValue({
  id,
  policy,
  editing,
  problem,
  onChange,
}: ValueProps<{ partyAttribute: string }> & { editing: Pick<Editing, "objectId" | "processId"> }) {
  const parties = useSuspenseQuery(
    attributeList({ object_id: editing.objectId, process_id: editing.processId }),
  ).data.items.filter((a) => !a.archived_at && a.type === "record_reference");
  return (
    <Select
      id={fieldId(id, "partyAttribute")}
      label="Party"
      value={policy.partyAttribute}
      problem={problem}
      onChange={(slug) => onChange({ partyAttribute: slug })}
    >
      {!policy.partyAttribute && (
        <NativeSelectOption value="">Choose a record attribute</NativeSelectOption>
      )}
      {selectOptions([
        ...parties.map((a): [string, string] => [a.slug, a.name]),
        ...keptChoice(
          policy.partyAttribute,
          parties.map((a) => a.slug),
        ),
      ])}
    </Select>
  );
}

function AppValue({ id, policy, problem, onChange }: ValueProps<{ app: string }>) {
  const apps = useQuery(installationList).data?.items.filter((i) => i.status === "active") ?? [];
  return (
    <Select
      id={fieldId(id, "app")}
      label="App"
      value={policy.app}
      problem={problem}
      onChange={(slug) => onChange({ app: slug })}
    >
      {!policy.app && <NativeSelectOption value="">Choose an app</NativeSelectOption>}
      {selectOptions([
        ...apps.map((a): [string, string] => [a.slug, a.name]),
        ...keptChoice(
          policy.app,
          apps.map((a) => a.slug),
        ),
      ])}
    </Select>
  );
}

interface SettingsProps {
  id: string;
  requirement: Requirement;
  editing: Editing;
  problems: Partial<Record<string, string>>;
  update: (patch: Partial<Requirement>) => void;
}

// Evidence before deciding --------------------------------------------------------------------

/**
 * "At least 2 items of evidence and Quote at least 2", each document type by its name, as its
 * picker shows it, never its id (final review S10); "None beyond its documents" for none.
 */
export const evidenceSummary = (r: Requirement, typeName: (slug: string) => string) => {
  const parts = [
    ...(r.requires?.evidence
      ? [`at least ${plural(r.requires.evidence.min, "item")} of evidence`]
      : []),
    ...(r.requires?.documents ?? [])
      .filter((d) => d.min !== undefined || d.role !== undefined)
      .map(
        (d) =>
          `${typeName(d.type)}${d.min ? ` at least ${d.min}` : ""}${d.role ? ` as ${d.role}` : ""}`,
      ),
  ];
  return parts.length ? and.format(parts) : "None beyond its documents";
};

/**
 * What a decider must have before deciding: a number of items of evidence of any kind, and for
 * each document type it asks for, how many and under what role.
 */
export function EvidenceSetting({ id, requirement: r, problems, update }: SettingsProps) {
  const documents = r.requires?.documents ?? [];
  const types = useQuery(documentTypeList).data?.items ?? [];
  const typeName = (slug: string) => types.find((t) => t.slug === slug)?.name ?? slug;
  const number = (value: string) => (value === "" ? undefined : Number(value));
  const setDocument = (i: number, patch: { min?: number | undefined; role?: string | undefined }) =>
    update({
      requires: {
        ...r.requires,
        documents: documents.map((d, n) => {
          if (n !== i) return d;
          const next = { ...d, ...patch };
          return {
            type: next.type,
            ...(next.min ? { min: next.min } : {}),
            ...(next.role ? { role: next.role } : {}),
          };
        }),
      },
    });
  return (
    <Setting
      id={fieldId(id, "evidence-setting")}
      title="Evidence before deciding"
      summary={evidenceSummary(r, typeName)}
    >
      <TextField
        id={fieldId(id, "evidence")}
        label="Items of evidence, at least"
        type="number"
        min={1}
        inputMode="numeric"
        value={r.requires?.evidence?.min ?? ""}
        onChange={(event) => {
          const min = number(event.target.value);
          update({ requires: { ...r.requires, evidence: min ? { min } : undefined } });
        }}
        problem={problems["requires.evidence"]}
        description="Of any kind, typed items included. Empty for none."
      />
      {documents.map((d, i) => (
        <div key={d.type} className="grid gap-3 md:col-span-2 md:grid-cols-2">
          <TextField
            id={fieldId(id, `documents.${i}.min`)}
            label={`${typeName(d.type)}, at least`}
            type="number"
            min={1}
            inputMode="numeric"
            value={d.min ?? ""}
            onChange={(event) => setDocument(i, { min: number(event.target.value) })}
            problem={problems[`requires.documents.${i}.min`]}
          />
          <TextField
            id={fieldId(id, `documents.${i}.role`)}
            label={`${typeName(d.type)}, as`}
            value={d.role ?? ""}
            onChange={(event) => setDocument(i, { role: event.target.value || undefined })}
            problem={problems[`requires.documents.${i}.role`]}
            description="Optional. A name that tells two documents of one type apart."
          />
        </div>
      ))}
    </Setting>
  );
}

// Email and sign-in ---------------------------------------------------------------------------

/** Whether the person asked may hand it on, as the engine defaults it by kind. */
const reassignableByDefault = (r: Requirement) =>
  r.kind === "submission" || r.kind === "acknowledgement";

/**
 * How the emailed page may be used to decide it: whether the person must sign in first, and
 * whether the person asked may hand it to someone else.
 */
export function SignInSetting({ id, requirement: r, update }: SettingsProps) {
  const reassignable = r.reassignableByAssignee ?? reassignableByDefault(r);
  const summary = [
    r.requireSignIn
      ? "Sign in to decide from an email"
      : "Decided from an email without signing in",
    reassignable ? "the person asked may hand it on" : "the person asked may not hand it on",
  ].join("; ");
  return (
    <Setting id={fieldId(id, "sign-in-setting")} title="Email and sign-in" summary={summary}>
      <Check
        id={fieldId(id, "requireSignIn")}
        label="Sign in to decide from an email"
        checked={r.requireSignIn === true}
        onChange={(on) => update({ requireSignIn: on || undefined })}
      />
      <Check
        id={fieldId(id, "reassignableByAssignee")}
        label="The person asked may hand it to someone else"
        checked={reassignable}
        onChange={(on) =>
          update({ reassignableByAssignee: on === reassignableByDefault(r) ? undefined : on })
        }
      />
    </Setting>
  );
}

// When a case changes -------------------------------------------------------------------------

const triggerLabels: Record<keyof ImpactTriggers, string> = {
  onEvidenceSuperseded: "When new evidence replaces evidence a decision named",
  onFactChange: "When a fact a decision rests on changes",
  onDependencyReopen: "When a step it waits for is reopened",
};
const effectWords = { reconfirm: "Ask again", keep: "Keep the decision" } as const;

/** "Ask again on every change", or the triggers that keep, in a sentence. */
export const impactSummary = (triggers: ImpactEffects) => {
  const kept = (Object.keys(triggerLabels) as (keyof ImpactTriggers)[]).filter(
    (k) => triggers[k] === "keep",
  );
  if (!kept.length) return "Its decisions are asked again on every change";
  return `Keeps its decisions ${and.format(kept.map((k) => triggerLabels[k].toLowerCase()))}`;
};

/** The three triggers as selects, each its own choice or, where `inherit` names it, as the process. */
function Triggers({
  id,
  triggers,
  inherit,
  onChange,
}: {
  id: string;
  triggers: ImpactTriggers;
  inherit?: ImpactEffects;
  onChange: (triggers: ImpactTriggers) => void;
}) {
  return (Object.keys(triggerLabels) as (keyof ImpactTriggers)[]).map((k) => (
    <Select
      key={k}
      id={fieldId(id, k)}
      label={triggerLabels[k]}
      value={triggers[k] ?? ""}
      problem={undefined}
      onChange={(value) =>
        onChange({ ...triggers, [k]: value ? (value as "reconfirm" | "keep") : undefined })
      }
    >
      {inherit ? (
        <NativeSelectOption value="">As the process: {effectWords[inherit[k]]}</NativeSelectOption>
      ) : null}
      {selectOptions(Object.entries(effectWords))}
    </Select>
  ));
}

/**
 * What a change to the case does to this requirement's decisions (principle 7, the impact policy):
 * each trigger as the process sets it unless this requirement sets its own.
 */
export function RequirementImpactSetting({ id, editing }: SettingsProps) {
  const impact = editing.definition.impact;
  const own = impact?.perRequirement?.[id] ?? {};
  const process = impactTriggers(impact);
  const shown = impactTriggers({ ...process, ...own });
  return (
    <Setting
      id={fieldId(id, "impact-setting")}
      title="When the case changes"
      summary={impactSummary(shown)}
    >
      <Triggers
        id={`${id}-impact`}
        triggers={own}
        inherit={process}
        onChange={(triggers) => editing.change((def) => setRequirementImpact(def, id, triggers))}
      />
    </Setting>
  );
}

/**
 * The process's own impact policy, in its settings (AUT-X2): what new evidence, a changed fact, or a
 * reopened requirement does to the decisions made before, asked again unless it keeps them.
 */
export function ProcessImpact({
  impact,
  onChange,
}: {
  impact: ImpactPolicy | undefined;
  onChange: (triggers: ImpactTriggers) => void;
}) {
  const triggers = impactTriggers(impact);
  return (
    <Collapsible className="flex flex-col gap-3">
      <DisclosureTrigger>
        <span id="process-impact" className="text-left text-sm">
          <span className="font-medium text-foreground">When a case changes</span>
          <span className="text-muted-foreground"> · {impactSummary(triggers)}</span>
        </span>
      </DisclosureTrigger>
      <CollapsibleContent className="grid gap-4 md:grid-cols-3">
        <Triggers id="process-impact" triggers={triggers} onChange={onChange} />
      </CollapsibleContent>
    </Collapsible>
  );
}
