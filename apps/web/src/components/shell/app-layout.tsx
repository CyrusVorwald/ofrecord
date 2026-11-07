import { buttonVariants } from "@ofrecord/ui/components/button";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, Outlet, useParams, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { NewCaseDialog } from "@/components/cases/new-case-dialog";
import { NotHere } from "@/components/empty-states";
import { type StreamStatus, subscribeToEvents } from "@/lib/events";
import { useInboxBadge } from "@/lib/inbox-writes";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useReportTimeZone } from "@/lib/notifications";
import { doubtConnection, useOnline, useWaitingWrites, watchConnectivity } from "@/lib/online";
import { recall, remember, shownProject } from "@/lib/remembered";
import { useSession, useSessionEnded } from "@/lib/session";
import { projectList } from "@/lib/tables";
import { AppShell } from "./app-shell";
import { useInShell } from "./command-palette";
import { PageHeader } from "./page-header";

/**
 * The signed-in frame around `children`, the route's page by default, with the session, the
 * Projects, and the event stream: drawn once, so a page already in the shell, as Not found drawn
 * where no route matched, adds no second one.
 */
export function AppLayout({ children = <Outlet /> }: { children?: ReactNode }) {
  if (useInShell()) return children;
  return <Shell>{children}</Shell>;
}

function Shell({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const session = useSession();
  const { items: projects } = useSuspenseQuery(projectList).data;
  // Archived projects are read by address, never offered or defaulted to.
  const open = projects.filter((p) => !p.archived_at);
  const { projectSlug } = useParams({ strict: false });
  const unread = useInboxBadge();
  const [stream, setStream] = useState<StreamStatus>("open");
  const online = useOnline();
  const sessionEnded = useSessionEnded();
  useEffect(watchConnectivity, []);
  useEffect(
    () =>
      subscribeToEvents(queryClient, (status) => {
        setStream(status);
        // A stream that dropped may mean the connection did: the app asks its server.
        if (status === "down") doubtConnection();
      }),
    [queryClient],
  );
  const waiting = useWaitingWrites(queryClient);
  // The waiting changes are in this tab alone: leaving asks first.
  useLeaveGuard(queryClient, waiting > 0 || !online);
  useReportTimeZone(queryClient, session);
  const page = projects.find((p) => p.slug === projectSlug);
  // New case over this page, by its masked address (wave 7, CT-4).
  const newCase = useSearch({ strict: false }) as { new?: string; newProcess?: string };
  const [last, setLast] = useState(() => recall(session, "project"));
  useEffect(() => {
    if (!page || page.archived_at || page.id === last) return;
    remember(session, "project", page.id);
    setLast(page.id);
  }, [session, page, last]);

  return (
    <AppShell
      session={session}
      projects={open}
      project={shownProject(projects, open, projectSlug, last)}
      unread={unread}
      waiting={waiting}
      connection={
        sessionEnded
          ? "signed-out"
          : !online
            ? navigator.onLine
              ? "unreachable"
              : "offline"
            : stream === "down"
              ? "reconnecting"
              : "live"
      }
    >
      {children}
      {newCase.new && (
        <NewCaseDialog
          key={`${newCase.new}:${newCase.newProcess ?? ""}`}
          projectSlug={newCase.new}
          process={newCase.newProcess}
        />
      )}
    </AppShell>
  );
}

/** A Project the reader cannot see, one that does not exist, or any other address: in the shell. */
export function ShellNotFound() {
  return (
    <>
      <PageHeader crumbs={[{ label: "Not found" }]} />
      <div className="flex flex-1 p-6">
        <NotHere
          title="Not found"
          description="This page does not exist, or you cannot see it."
          action={
            <Link to="/inbox" className={buttonVariants({ variant: "outline", touch: true })}>
              Back to inbox
            </Link>
          }
        />
      </div>
    </>
  );
}

/** Not found in the shell, as every signed-in page is. */
export function SignedInNotFound() {
  return (
    <AppLayout>
      <ShellNotFound />
    </AppLayout>
  );
}
