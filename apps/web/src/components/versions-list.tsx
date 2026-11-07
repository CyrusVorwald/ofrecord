import { cn } from "@ofrecord/ui/lib/utils";
import type { ReactNode } from "react";
import { ActorName } from "@/components/actor-name";
import { type Fact, Facts } from "@/components/facts";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { textLink } from "@/components/tab-link";
import type { LinkRender } from "@/components/version-editor";
import { formatDateTime } from "@/lib/format";

/** Why its author published a version (AU-13), first of its facts where they said; nothing otherwise. */
export const reasonFacts = (version: { reason?: string | null | undefined }): Fact[] =>
  version.reason ? [["Why", version.reason]] : [];

/** Why a version was published where its author said, when it was, and by whom. */
export const savedFacts = (version: {
  created_at: string;
  saved_by_actor_id: string;
  reason?: string | null | undefined;
}): Fact[] => [
  ...reasonFacts(version),
  ["Published", formatDateTime(version.created_at)],
  ["Published by", <ActorName key="by" id={version.saved_by_actor_id} />],
];

/** "Restored from: Version 2" for a version saved from an earlier one (wave 7, AU-3); nothing otherwise. */
export const restoredFacts = (
  version: { restored_from_version_id?: string | null | undefined },
  versions: readonly { id: string; version_number: number }[],
): Fact[] => {
  const from = versions.find((v) => v.id === version.restored_from_version_id);
  return from ? [["Restored from", `Version ${from.version_number}`]] : [];
};

/** The way from an earlier version's page to the current one, drawn by `link`. */
export const CurrentVersionLink = ({ link, number }: { link: LinkRender; number: number | null }) =>
  link({ className: cn(textLink, "self-start"), children: `Current version: ${number}` });

/**
 * Every version of a definition, in the order given, each "Version N" over its `facts`: the current
 * one marked, "Current" unless `mark` says otherwise, and not a link to the page it is on, each
 * other a link to its page, drawn by `link`, and under its facts any `detail`. A process's, a
 * form's, and a policy's pages list them (docs/client-architecture.md), and comparing or restoring
 * a version starts from a row.
 */
export function VersionsList<V extends { id: string; version_number: number }>({
  versions,
  currentId,
  mark = "Current",
  level = 3,
  link,
  facts,
  detail,
}: {
  versions: V[];
  currentId: string | null;
  mark?: string;
  level?: 2 | 3;
  link: (version: V, props: Parameters<LinkRender>[0]) => ReactNode;
  facts: (version: V) => Fact[];
  /** What each row says under its facts: what the version changed. */
  detail?: (version: V) => ReactNode;
}) {
  return (
    <Section title="Versions" level={level}>
      <ListGroup name="Versions" layout="plain">
        {versions.map((v) => (
          <ListRow
            layout="plain"
            key={v.id}
            render={<li />}
            className="items-start max-md:flex-col max-md:gap-1"
          >
            <div className="flex min-w-32 gap-2">
              {v.id === currentId ? (
                <>
                  <span className="font-medium">Version {v.version_number}</span>
                  <span className="text-muted-foreground">{mark}</span>
                </>
              ) : (
                link(v, {
                  className:
                    "font-medium underline-offset-4 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center",
                  children: `Version ${v.version_number}`,
                })
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Facts facts={facts(v)} />
              {detail?.(v)}
            </div>
          </ListRow>
        ))}
      </ListGroup>
    </Section>
  );
}

/** One version: its number over any `facts`, then `children`, as a process's and a form's pages show it. */
export function VersionSection({
  number,
  facts,
  children,
}: {
  number: number;
  facts?: Fact[] | undefined;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby="version-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h2 id="version-heading" className="text-lg font-semibold">
          Version {number}
        </h2>
        {facts && <Facts facts={facts} />}
      </div>
      {children}
    </section>
  );
}
