import { Link } from "@tanstack/react-router";
import { ListGroup, ListRow } from "@/components/list-rows";
import { useListNavigation } from "@/hooks/use-list-navigation";

/**
 * The new case page while several processes can start a case and the address names none: each by
 * name, a link to the page under it. The arrow keys or j and k move through them from the moment
 * the page shows, and Enter follows one.
 */
export function ProcessChoice({
  projectSlug,
  processes,
}: {
  projectSlug: string;
  processes: { id: string; name: string; slug: string }[];
}) {
  const { itemProps } = useListNavigation(
    processes.map((p) => p.slug),
    undefined,
    false,
    { primary: true },
  );
  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">New case</h1>
      <p className="mt-1 mb-6 text-sm text-muted-foreground">Choose a process.</p>
      <div className="max-w-2xl">
        <ListGroup name="Processes" layout="plain">
          {processes.map((p) => (
            <li key={p.id}>
              <ListRow
                layout="plain"
                render={
                  <Link
                    to="/projects/$projectSlug/cases/new"
                    params={{ projectSlug }}
                    search={{ process: p.slug }}
                  />
                }
                {...itemProps(p.slug)}
                className="font-medium max-md:min-h-11"
              >
                {p.name}
              </ListRow>
            </li>
          ))}
        </ListGroup>
      </div>
    </>
  );
}
