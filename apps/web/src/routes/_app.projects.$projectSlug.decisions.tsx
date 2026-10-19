import { evidenceStates, evidenceWords, type QueryFilter } from "@ofrecord/schemas/query";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useId } from "react";
import {
  readSubjectSearch,
  rowClasses,
  SubjectListPage,
  useSubjectList,
} from "@/components/insights/subject-list";
import type { Output } from "@/lib/api";
import { formatAge } from "@/lib/format";
import { useProject } from "@/lib/tables";

/**
 * The Decisions list (docs/client-architecture.md, The Decisions list; wave 6): where a drill on
 * decisions lands, and how a supervisor reads how decisions were made. Its filter is the case
 * query over decisions, in the address; a list's cases come as `case matches` their filter.
 */

export const Route = createFileRoute("/_app/projects/$projectSlug/decisions")({
  validateSearch: readSubjectSearch,
  component: DecisionsPage,
});

type Item = Output<"list-decisions">["items"][number];

/** The conditions the page's own control sets: how evidence was opened. */
const EVIDENCE = "evidence";

function DecisionsPage() {
  const project = useProject();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const query = useSubjectList("list-decisions", search);
  return (
    <SubjectListPage<Item>
      title="Decisions"
      noun={["decision", "decisions"]}
      query={query}
      filtered={search.filter !== undefined}
      onClear={() => void navigate({ search: { as_of: search.as_of } })}
      controls={
        <EvidenceChoice
          value={evidenceOf(search.filter)}
          onChange={(value) =>
            void navigate({ search: { ...search, filter: withEvidence(search.filter, value) } })
          }
        />
      }
      row={(d) => <DecisionRow key={d.id} decision={d} projectSlug={project.slug} />}
    />
  );
}

/**
 * One decision: "Case 1042 · Quote approval · Approve by Rowan Reviewer · 2 days ago · opened 2 of
 * 3 evidence · draft edited" (design 4.5), the row a link to its case.
 */
function DecisionRow({ decision: d, projectSlug }: { decision: Item; projectSlug: string }) {
  const parts = [
    d.requirement_name,
    `${d.outcome} by ${d.decided_by.name}${d.on_behalf_of ? ` for ${d.on_behalf_of.name}` : ""}`,
    formatAge(d.decided_at),
    d.evidence_named
      ? `opened ${d.evidence_opened} of ${d.evidence_named} evidence`
      : "no evidence named",
    ...(d.draft ? [d.draft === "sent_edited" ? "draft edited" : "draft sent as is"] : []),
    ...(d.how_identified === "agent" ? ["by an agent"] : []),
  ];
  return (
    <li className="border-b">
      <Link
        to="/projects/$projectSlug/cases/$caseId"
        params={{ projectSlug, caseId: d.case_id }}
        className={rowClasses}
      >
        <span className="text-muted-foreground tabular-nums">Case {d.case_number}</span>
        <span className="truncate font-medium">{d.case_title}</span>
        <span className="w-full truncate text-muted-foreground md:w-auto md:flex-1">
          {parts.join(" · ")}
        </span>
      </Link>
    </li>
  );
}

function EvidenceChoice({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <span className="flex items-center gap-2">
      <label htmlFor={id} className="text-muted-foreground">
        Evidence
      </label>
      <NativeSelect id={id} size="sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <NativeSelectOption value="">Any</NativeSelectOption>
        {evidenceStates.map((s) => (
          <NativeSelectOption key={s} value={s}>
            {evidenceWords[s]}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </span>
  );
}

/** The evidence state the filter's top level names, or none. */
function evidenceOf(filter: QueryFilter | undefined): string {
  const top = filter && "and" in filter ? filter.and : filter ? [filter] : [];
  const found = top.find((f) => "field" in f && f.field === EVIDENCE);
  return found && "value" in found && Array.isArray(found.value) ? String(found.value[0]) : "";
}

/** The filter with its evidence condition set to `value`, or dropped for none. */
function withEvidence(filter: QueryFilter | undefined, value: string): QueryFilter | undefined {
  const top = filter && "and" in filter ? filter.and : filter ? [filter] : [];
  const rest = top.filter((f) => !("field" in f && f.field === EVIDENCE));
  const next = value ? [...rest, { field: EVIDENCE, op: "any_of" as const, value: [value] }] : rest;
  return next.length === 0 ? undefined : next.length === 1 ? next[0] : { and: next };
}
