import { createFileRoute, useRouter } from "@tanstack/react-router";
import { TeamsTab } from "@/components/teams/teams-tab";
import { optionalString } from "@/lib/search-params";

/**
 * OfRecord's tab in Teams (ADR 0014, Boundary installs): the one page Teams may frame. It signs the
 * person in through Teams single sign-on, then goes to My work, the Inbox, or the page an activity
 * feed entry named, inside the frame, so no other page is ever loaded into Teams by address.
 */
export const Route = createFileRoute("/teams")({
  validateSearch: (search: Record<string, unknown>): { view?: string; host?: string } => ({
    ...optionalString(search, "view"),
    ...optionalString(search, "host"),
  }),
  component: TeamsPage,
});

function TeamsPage() {
  const { view, host } = Route.useSearch();
  const router = useRouter();
  return <TeamsTab view={view} host={host} go={(to) => router.history.replace(to)} />;
}
