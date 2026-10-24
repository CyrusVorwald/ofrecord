import { useQuery } from "@tanstack/react-query";
import { ErrorMessage } from "@/components/error-message";
import { Select, selectOptions } from "@/components/fields";
import { Section } from "@/components/section";
import { apiFetch } from "@/lib/api";
import { useCompareWith } from "@/lib/compare-with";
import { keys } from "@/lib/keys";
import { Changes } from "./report";

interface Versioned {
  id: string;
  version_number: number;
}

/** A read of what going from one version to another changes, a sentence each. */
export type Comparison = (
  from: string,
  to: string,
) => {
  queryKey: readonly unknown[];
  queryFn: (context: { signal: AbortSignal }) => Promise<{ changes: string[] }>;
};

/** What going from one version of a process to another changes, as the engine says it (AU-3). */
export const processComparison =
  (projectId: string, processId: string): Comparison =>
  (from, to) => ({
    queryKey: keys.lists("process-versions", {
      project_id: projectId,
      process_id: processId,
      compare: [from, to],
    }),
    queryFn: ({ signal }) =>
      apiFetch(
        "compare-process-versions",
        { project_id: projectId, process_id: processId, from_version_id: from, to_version_id: to },
        { signal },
      ),
  });

/** What going from one version of a form to another changes, as the engine says it (AU-10). */
export const formComparison =
  (formId: string): Comparison =>
  (from, to) => ({
    queryKey: keys.lists("form-versions", { form_id: formId, compare: [from, to] }),
    queryFn: ({ signal }) =>
      apiFetch(
        "compare-form-versions",
        { form_id: formId, from_version_id: from, to_version_id: to },
        { signal },
      ),
  });

/**
 * "Compare with" on a version's page (wave 7, AU-3), as Snowflake compares with the current
 * version: a choice of the process's other versions, the current one first chosen for an earlier
 * version and the one before for the current, and what going from the older to the newer changes,
 * a sentence each, in the order they were saved.
 */
export function CompareVersions({
  comparison,
  version,
  versions,
  currentId,
}: {
  comparison: Comparison;
  version: Versioned;
  versions: Versioned[];
  currentId: string | null;
}) {
  const before = versions.find((v) => v.version_number === version.version_number - 1);
  const current = versions.find((v) => v.id === currentId);
  const { others, other, choose, older, newer } = useCompareWith(
    versions,
    version,
    version.id === currentId ? before : current,
  );
  const changes = useQuery({
    ...comparison(older?.id ?? version.id, newer?.id ?? version.id),
    enabled: !!(older && newer),
    // A saved version never changes, so what two of them differ by never goes stale.
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (!other || !older || !newer) return null;
  return (
    <Section title="Compare" level={3}>
      <Select
        id="compare-with"
        label="Compare with"
        hideLabel
        className="max-w-60"
        value={other.id}
        onChange={choose}
      >
        {selectOptions(
          others.map((v): [string, string] => [
            v.id,
            `Version ${v.version_number}${v.id === currentId ? " (current)" : ""}`,
          ]),
        )}
      </Select>
      <div aria-live="polite" className="flex flex-col gap-1">
        <p className="font-medium">
          From version {older.version_number} to version {newer.version_number}
        </p>
        {changes.data ? (
          changes.data.changes.length ? (
            <Changes changes={changes.data.changes} />
          ) : (
            <p>No changes</p>
          )
        ) : changes.error ? (
          <ErrorMessage error={changes.error} />
        ) : (
          <p className="text-muted-foreground">Comparing</p>
        )}
      </div>
    </Section>
  );
}
