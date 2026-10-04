import type { Milestone, ProcessDefinition, Requirement, Stage } from "@ofrecord/schemas";
import { Item } from "@ofrecord/ui/components/item";
import { useSuspenseQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Facts } from "@/components/facts";
import { Section } from "@/components/section";
import { caseStateLabels, kindLabels } from "@/lib/format";
import { documentTypeList, policyList } from "@/lib/tables";

/** How a definition's parts are named in its summaries: by the names authored, or the server's. */
export function useDefinitionNames(definition: ProcessDefinition, projectId: string) {
  const policies = useSuspenseQuery(policyList(projectId)).data.items;
  const documentTypes = useSuspenseQuery(documentTypeList).data.items;
  const stages = definition.stages ?? [];
  const names = new Map(
    [...definition.requirements, ...definition.milestones].map((p) => [p.id, p.name]),
  );
  return {
    /** Requirements' or milestones' names by their ids, else the ids, joined. */
    of: (ids: readonly string[] | undefined) =>
      ids?.length ? ids.map((id) => names.get(id) ?? id).join(", ") : undefined,
    policy: (slug: string) => policies.find((p) => p.slug === slug)?.name ?? slug,
    documentType: (slug: string) => documentTypes.find((d) => d.slug === slug)?.name ?? slug,
    /** The stage that holds a requirement. */
    stageOf: (id: string) => stages.find((s) => s.requirements.includes(id))?.name,
  };
}

type DefinitionNames = ReturnType<typeof useDefinitionNames>;

const joined = (values: string[] | undefined) => (values?.length ? values.join(", ") : undefined);

const decisionsNeeded = ({ satisfiedBy }: Requirement) =>
  "atLeast" in satisfiedBy ? String(satisfiedBy.atLeast) : "all" in satisfiedBy ? "All" : undefined;

export function RequirementSummary({
  requirement: r,
  names,
}: {
  requirement: Requirement;
  names: DefinitionNames;
}) {
  return (
    <Summary
      name={r.name}
      marks={[
        r.enforcement === "mandatory" && "Mandatory",
        r.discretionary && "Added only when needed",
      ]}
    >
      <Facts
        facts={[
          ["Kind", kindLabels[r.kind]],
          [
            "Who is asked",
            "role" in r.assignment ? r.assignment.role : joined(r.assignment.members),
          ],
          ["Decisions needed", decisionsNeeded(r)],
          ["Waits for", names.of(r.dependsOn)],
          ["Different decider from", names.of(r.distinctFrom)],
          ["Cites", joined(r.cites?.map(names.policy))],
          ["Documents", joined(r.requires?.documents?.map((d) => names.documentType(d.type)))],
          ["Due within (hours)", r.deadlineHours],
          ["Stage", names.stageOf(r.id)],
          ["Outcomes", joined(r.outcomes?.map((o) => o.name))],
        ]}
      />
    </Summary>
  );
}

export function StageSummary({ stage, names }: { stage: Stage; names: DefinitionNames }) {
  return (
    <Summary name={stage.name}>
      <Facts
        facts={[
          ["Entered at", stage.entersWhen ? names.of([stage.entersWhen]) : "The start"],
          ["Completes at", names.of([stage.completesAt])],
        ]}
      />
    </Summary>
  );
}

export function MilestoneSummary({
  milestone,
  names,
}: {
  milestone: Milestone;
  names: DefinitionNames;
}) {
  return (
    <Summary name={milestone.name}>
      <Facts
        facts={[
          ["Requires", names.of(milestone.requires)],
          ["Ends the case as", milestone.final && caseStateLabels[milestone.final]],
        ]}
      />
    </Summary>
  );
}

/** A part's name, with the words that mark it muted beside it, over its facts. */
function Summary({
  name,
  marks = [],
  children,
}: {
  name: string;
  marks?: (string | false | undefined)[];
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <p className="flex flex-wrap gap-x-2">
        <span className="font-medium break-words">{name}</span>
        {marks.map(
          (mark) =>
            mark && (
              <span key={mark} className="text-muted-foreground">
                {mark}
              </span>
            ),
        )}
      </p>
      {children}
    </div>
  );
}

/** A definition, read-only: its requirements, its stages when it has any, and its milestones. */
export function DefinitionView({
  definition,
  projectId,
}: {
  definition: ProcessDefinition;
  projectId: string;
}) {
  const names = useDefinitionNames(definition, projectId);
  const list = <T extends { id: string }>(
    title: string,
    parts: T[],
    summary: (part: T) => ReactNode,
  ) => (
    <Section title={title} level={3}>
      <ul aria-label={title} className="-mx-3 flex flex-col">
        {parts.map((part) => (
          <Item key={part.id} render={<li />}>
            {summary(part)}
          </Item>
        ))}
      </ul>
    </Section>
  );
  return (
    <>
      {list("Requirements", definition.requirements, (r) => (
        <RequirementSummary requirement={r} names={names} />
      ))}
      {definition.stages?.length
        ? list("Stages", definition.stages, (s) => <StageSummary stage={s} names={names} />)
        : null}
      {list("Milestones", definition.milestones, (m) => (
        <MilestoneSummary milestone={m} names={names} />
      ))}
    </>
  );
}
