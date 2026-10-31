import { Button } from "@ofrecord/ui/components/button";
import { Link } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { SearchField } from "@/components/search-field";
import { textLink } from "@/components/tab-link";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { matchingProcesses, type StartableGroup, type StartableProcess } from "@/lib/intake";

/**
 * The new case page while several processes can start a case and the address names none: each by
 * name, a link to the page under it. The arrow keys or j and k move through them from the moment
 * the page shows, and Enter follows one.
 */
export function ProcessChoice({
  projectSlug,
  processes,
  elsewhere = false,
}: {
  projectSlug: string;
  processes: StartableProcess[];
  /** The reader may start cases in another Project too, whose processes New case lists (SC-4). */
  elsewhere?: boolean;
}) {
  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">New case</h1>
      <p className="mt-1 mb-6 text-sm text-muted-foreground">
        Choose a process.
        {elsewhere && (
          <>
            {" "}
            <Link to="/new" className={textLink}>
              Another project
            </Link>
          </>
        )}
      </p>
      <ProcessRows
        groups={[{ project: { id: projectSlug, name: "Processes", slug: projectSlug }, processes }]}
      />
    </>
  );
}

/**
 * New case across the Projects (CMP-8): what the reader may start, under each Project's name, and
 * the search that narrows it by a process's or a Project's name, kept in the address as `q`. With
 * nothing to start, who to ask.
 */
export function ProcessCatalog({
  groups,
  q,
  onSearch,
  mayStart,
}: {
  groups: StartableGroup[];
  q: string | undefined;
  onSearch: (q: string | undefined, replace: boolean) => void;
  /** Whether the reader may start cases in some project, which tells nothing published from no role. */
  mayStart: boolean;
}) {
  if (groups.length === 0)
    return mayStart ? (
      <NotHere
        title="No process is published yet"
        description="Cases start once an administrator publishes a process in a project."
      />
    ) : (
      <NotHere
        title="You cannot start cases yet"
        description="Ask an administrator for a role that can start cases in a project."
      />
    );
  const shown = matchingProcesses(groups, q);
  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">New case</h1>
      <p className="mt-1 mb-4 text-sm text-muted-foreground">Choose a process.</p>
      <div className="mb-6 flex items-center gap-2">
        <SearchField label="Search processes" value={q} onChange={onSearch} open />
      </div>
      {shown.length ? (
        <ProcessRows groups={shown} titled from="new" />
      ) : (
        <p className="text-sm text-muted-foreground">
          No process matches.{" "}
          <Button variant="link" className="h-auto p-0" onClick={() => onSearch(undefined, false)}>
            Clear search
          </Button>
        </p>
      )}
    </>
  );
}

/**
 * The processes to choose from, one list for the keys: under each Project's name when `titled`, as
 * New case across the Projects groups them (CMP-8), and as one plain list inside a Project. A
 * choice made `from` New case links back to it.
 */
function ProcessRows({
  groups,
  titled = false,
  from,
}: {
  groups: StartableGroup[];
  titled?: boolean;
  from?: "new";
}) {
  const key = (g: StartableGroup, p: StartableProcess) => `${g.project.slug}/${p.slug}`;
  const { itemProps } = useListNavigation(
    groups.flatMap((g) => g.processes.map((p) => key(g, p))),
    undefined,
    false,
    { primary: true },
  );
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {groups.map((g) => (
        <section key={g.project.id} aria-label={titled ? g.project.name : undefined}>
          <ListGroup name={g.project.name} titled={titled} layout="plain">
            {g.processes.map((p) => (
              <li key={p.id}>
                <ListRow
                  layout="plain"
                  render={
                    <Link
                      to="/projects/$projectSlug/cases/new"
                      params={{ projectSlug: g.project.slug }}
                      search={{ process: p.slug, ...(from ? { from } : {}) }}
                    />
                  }
                  {...itemProps(key(g, p))}
                  // The row standard: one line, or two with the process's line (VS-1, VS-1a).
                  className={p.description ? rowStandard.two : rowStandard.one}
                >
                  <span className="flex min-w-0 flex-col">
                    <span data-row-title className={rowStandard.title}>
                      {p.name}
                    </span>
                    {p.description && (
                      <span className={`truncate ${rowStandard.meta}`} title={p.description}>
                        {p.description}
                      </span>
                    )}
                  </span>
                </ListRow>
              </li>
            ))}
          </ListGroup>
        </section>
      ))}
    </div>
  );
}
