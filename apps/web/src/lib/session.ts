import type { PermissionName } from "@ofrecord/schemas/lists";
import { type OperationName, operations } from "@ofrecord/schemas/operations";
import { sharesViews } from "@ofrecord/schemas/view-permissions";
import type { QueryClient } from "@tanstack/react-query";
import { queryOptions, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { ApiError, apiFetch, type Output } from "./api";
import { holdCalendarZone, holdReaderTime } from "./format";
import { HOME_BOUND_MS, keys } from "./keys";
import { forgetOthers } from "./remembered";
import { applyTheme } from "./theme";

export type Session = Output<"whoami">;

export const sessionOptions = queryOptions({
  queryKey: keys.session(),
  queryFn: async ({ signal }) => {
    const session = await apiFetch("whoami", {}, { signal });
    // Every other person's kept keys go first, so nothing after can skip it: a session that
    // expired on a shared computer leaves the next one nothing of the last person's. A whoami sent
    // before another person signed in on another tab, answered late, sweeps that person's keys:
    // a layout or a pane's width is lost, nothing is shown to anyone, so it is accepted.
    forgetOthers(session);
    holdCalendarZone(session.organization.time_zone);
    // How the reader reads times, and their theme, before anything is drawn (wave 7, D-14). A stored
    // zone overrides the device's only when they chose it on Profile (review S6).
    if (session.member) {
      const m = session.member;
      holdReaderTime(m.time_zone_chosen ? m.time_zone : null, m.time_format);
      applyTheme(session.member.theme);
    }
    return session;
  },
});

export const useSession = () => useSuspenseQuery(sessionOptions).data;

/**
 * The home `/` sends the reader to (routes/_app.index.tsx): the session's, read again when it is
 * older than `HOME_BOUND_MS`, since a home archived, deleted or unshared by someone else sends the
 * reader no event (lib/keys.ts, `readFreshness.session`). A read that fails for any reason but the
 * session's end follows the home already held, rather than stopping the reader at an error.
 */
export async function homeToFollow(
  queryClient: QueryClient,
  cached: Session,
): Promise<Session["home"]> {
  try {
    return (await queryClient.fetchQuery({ ...sessionOptions, staleTime: HOME_BOUND_MS })).home;
  } catch (error) {
    if (isSignedOut(error)) throw error;
    return cached.home;
  }
}

/**
 * The session the shell has read, without suspending and never a read of its own: for a hook
 * that keeps something for the reader and draws before, or outside, the signed-in shell.
 */
export const useKnownSession = () => useQuery({ ...sessionOptions, enabled: false }).data;

/**
 * Whether the reader holds every permission the operation lists, across the Organization and, when
 * a Project is named, in it too, as the server reads grants. That answers for the reads and soft
 * writes, whose permissions the registry checks, and for `start-case`, which checks its own; another
 * command is judged by the engine, and a case's `evaluation.actions` answers for it.
 */
export function mayRun(session: Session, operation: OperationName, projectId?: string): boolean {
  const held = heldIn(session, projectId);
  return operations[operation].permissions.every((permission) => held.has(permission));
}

/** The permissions the reader holds across the Organization and, when one is named, in the Project. */
export const heldIn = ({ permissions: { organization, projects } }: Session, projectId?: string) =>
  new Set([...organization, ...((projectId && projects[projectId]) || [])]);

/**
 * Whether the reader may export a list as CSV (`project.export`; owner, 27 October): in the
 * Project named, else anywhere, as an organization's records of no project need.
 */
export const mayExport = (session: Session, projectId?: string | null) =>
  projectId
    ? heldIn(session, projectId).has("project.export")
    : holdsAnywhere(session, "project.export");

/**
 * Whether the reader may share a View with the Project, before a View's own `may_share` says so:
 * write access, or managing its definitions, as the service's `create-view` checks.
 */
export const mayShareViews = (session: Session, projectId: string) =>
  sharesViews(heldIn(session, projectId));

/** Whether the reader may start a case in the Project, which none does once it is archived. */
export const mayStartCase = (
  session: Session,
  project: { id: string; archived_at: string | null },
) => !project.archived_at && mayRun(session, "start-case", project.id);

const administering: readonly PermissionName[] = [
  "org.manage",
  "org.members.manage",
  "org.definitions.manage",
];

/** Whether the reader holds a permission across the Organization or in some Project. */
const holdsAnywhere = (
  { permissions: { organization, projects } }: Session,
  permission: PermissionName,
) => [organization, ...Object.values(projects)].some((held) => held.includes(permission));

/**
 * Whether the reader may undo an import (owner, 31 October; final review C14): its importer, or an
 * administrator of where it lives, the Project or, for an Organization's object, the Organization.
 */
export const mayUndoImport = (
  session: Session,
  job: { created_by_actor_id: string; project_id: string | null },
) =>
  job.created_by_actor_id === session.actor.id ||
  (job.project_id
    ? heldIn(session, job.project_id).has("project.manage")
    : session.permissions.organization.includes("org.manage"));

/** Whether the reader grants roles somewhere: `project.manage` across the Organization or in a Project. */
export const mayGrant = (session: Session): boolean => holdsAnywhere(session, "project.manage");

/** Whether the reader deletes others' comments in the Project: `project.manage` there or across the Organization. */
export const moderates = (session: Session, projectId: string | undefined) =>
  // A comment on an organization's record is deleted by its author alone, as the server holds.
  projectId !== undefined && heldIn(session, projectId).has("project.manage");

/** Whether the reader administers anything, and so sees the settings (docs/client/settings.md, Settings). */
export const administers = (session: Session): boolean =>
  session.permissions.organization.some((p) => administering.includes(p)) ||
  mayGrant(session) ||
  holdsAnywhere(session, "project.definitions.manage");

/** Whether the reader sets the Organization's permission rules and modes (`org.manage`, ADR 0013). */
export const administersOrganization = (session: Session): boolean =>
  session.permissions.organization.includes("org.manage");

/**
 * Whether the reader sets permission rules and modes above their own: the Organization's under
 * `org.manage`, or a Project's under `project.manage` there (ADR 0013, section 9).
 */
export const setsPermissions = (session: Session): boolean =>
  administersOrganization(session) || mayGrant(session);

/** Whether the reader may delegate their decisions somewhere, and so sees Delegations in the settings (2). */
export const mayDelegate = (session: Session): boolean =>
  holdsAnywhere(session, "project.assignments.complete");

/** Whether the reader is a Member, and so has their own notification settings. */
export const isMember = (session: Session): boolean => Boolean(session.member);

/** Whether the reader sees the settings: they administer something, may delegate (2), or are a Member. */
export const seesSettings = (session: Session): boolean =>
  administers(session) || mayDelegate(session) || isMember(session);

/**
 * Whether the reader configures the Project in the settings: renames it, enables a template in it,
 * which `list-templates` allows too since `enable-template` holds its permission, or saves its processes.
 */
export const managesProject = (session: Session, projectId: string): boolean =>
  mayRun(session, "update-project", projectId) ||
  mayRun(session, "enable-template", projectId) ||
  mayRun(session, "save-process-version", projectId);

/**
 * Whether the reader sees the Project's definitions in its settings, Processes, Objects, Forms, and
 * Policies: whoever may check a process there, the permission they all share.
 */
export const managesDefinitions = (session: Session, projectId: string): boolean =>
  mayRun(session, "check-process", projectId);

/** Sign-in, coming back to `returnTo`, in the Organization the last session named if there was one. */
export function signInUrl(returnTo: string, organization?: string): string {
  const query = new URLSearchParams({ return_to: returnTo });
  if (organization) query.set("organization", organization);
  return `/auth/sign-in?${query}`;
}

export const isSignedOut = (error: unknown): boolean =>
  error instanceof ApiError && error.code === "not_signed_in";

/** Sign-in from this page, in the Organization the session named. */
export function signInHere(queryClient: QueryClient): string {
  const organization = queryClient.getQueryData(sessionOptions.queryKey)?.organization.slug;
  return signInUrl(`${window.location.pathname}${window.location.search}`, organization);
}

/**
 * Whether a page's load found the session over, in a route's loader: the one read that sends the
 * browser to sign in. Every other read leaves the page and what was typed alone, and the shell says
 * the session ended.
 */
export const loadFoundSignedOut = (matches: readonly { status: string; error?: unknown }[]) =>
  matches.some((match) => match.status === "error" && isSignedOut(match.error));

let sessionEnded = false;
const listeners = new Set<() => void>();

/** Set when a read or a command finds the session over, and cleared by the next read that succeeds. */
export function setSessionEnded(ended: boolean) {
  if (ended === sessionEnded) return;
  sessionEnded = ended;
  for (const listener of listeners) listener();
}

export const useSessionEnded = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => sessionEnded,
    () => false,
  );
