import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { Select, selectOptions } from "@/components/fields";
import { Section } from "@/components/section";
import { apiFetch } from "@/lib/api";
import { keys } from "@/lib/keys";
import { Changes } from "./report";

interface Versioned {
  id: string;
  version_number: number;
}

/** What going from one version of a process to another changes, as the engine says it (AU-3). */
const comparison = (projectId: string, processId: string, from: string, to: string) => ({
  queryKey: keys.lists("process-versions", {
    project_id: projectId,
    process_id: processId,
    compare: [from, to],
  }),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch(
      "compare-process-versions",
      { project_id: projectId, process_id: processId, from_version_id: from, to_version_id: to },
      { signal },
    ),
  // A saved version never changes, so what two of them differ by never goes stale.
  staleTime: Number.POSITIVE_INFINITY,
});

/**
 * "Compare with" on a version's page (wave 7, AU-3), as Snowflake compares with the current
 * version: a choice of the process's other versions, the current one first chosen for an earlier
 * version and the one before for the current, and what going from the older to the newer changes,
 * a sentence each, in the order they were saved.
 */
export function CompareVersions({
  projectId,
  processId,
  version,
  versions,
  currentId,
}: {
  projectId: string;
  processId: string;
  version: Versioned;
  versions: Versioned[];
  currentId: string | null;
}) {
  const others = versions.filter((v) => v.id !== version.id);
  const before = versions.find((v) => v.version_number === version.version_number - 1);
  const [chosen, setChosen] = useState(
    (version.id === currentId ? before : others.find((v) => v.id === currentId))?.id ??
      others[0]?.id,
  );
  const other = others.find((v) => v.id === chosen);
  const [older, newer] =
    other && other.version_number < version.version_number ? [other, version] : [version, other];
  const changes = useQuery({
    ...comparison(projectId, processId, older.id, newer?.id ?? older.id),
    enabled: !!newer,
  });
  if (!other || !newer) return null;
  return (
    <Section title="Compare" level={3}>
      <Select
        id="compare-with"
        label="Compare with"
        hideLabel
        className="max-w-60"
        value={other.id}
        onChange={setChosen}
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
