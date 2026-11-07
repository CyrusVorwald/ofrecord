import { useQuery, useQueryClient } from "@tanstack/react-query";
import { startableAcross, startableProcesses } from "./intake";
import { recall, remembered } from "./remembered";
import { optionalString } from "./search-params";
import { mayRun, mayStartCase, type Session, useSession } from "./session";
import { organizationProcessList, type Project, useProject } from "./tables";

// New case is one address (wave 7; docs/interaction-standard.md, CT-3 and CT-4; DECISIONS.md, A
// new case is one address): `/projects/{slug}/cases/new`, which a link, a reload, another device,
// and a phone open as the page, and which a press in the app opens as a dialog over the page the
// reader is on, by route masking: the page under it keeps its own address in the app's history,
// the address bar shows New case's, and Back closes the dialog.

/** The search that opens New case over the page the reader is on: its Project, and its process. */
export interface NewCaseSearch {
  new?: string | undefined;
  newProcess?: string | undefined;
}

/** Reads `new` and `newProcess` from any page's search, as the signed-in layout does. */
export const newCaseSearch = (search: Record<string, unknown>): NewCaseSearch => ({
  ...optionalString(search, "new"),
  ...optionalString(search, "newProcess"),
});

/** New case's own address, the page a reload or a link opens. */
export const newCasePage = (projectSlug: string, process?: string) => ({
  to: "/projects/$projectSlug/cases/new" as const,
  params: { projectSlug },
  search: process ? { process } : {},
});

/**
 * Where New case's press goes: the page the reader is on with New case over it, shown as New
 * case's own address. The dialog itself sends a phone, and a form too long for one, to the page.
 */
export const newCaseOver = (projectSlug: string, process?: string) => ({
  to: "." as const,
  search: (was: Record<string, unknown>) => ({
    ...was,
    new: projectSlug,
    ...(process ? { newProcess: process } : {}),
  }),
  // A reload opens the address the bar shows, the page, not the dialog over the list.
  mask: { ...newCasePage(projectSlug, process), unmaskOnReload: true },
});

/** The process last started under, kept for the reader in their Organization (review minor 9). */
const lastKept = (session: Session) =>
  remembered<{ projectSlug: string; processSlug: string }>(session, "newCase.last");

/** Remembers the process a case was just started under, a per-viewer convenience (EF-4). */
export const rememberLastProcess = (session: Session, projectSlug: string, processSlug: string) =>
  lastKept(session).set({ projectSlug, processSlug });

/** The process last started under, as remembered here; none when nothing is or it does not read. */
function lastProcess(session: Session): { projectSlug: string; processSlug: string } | undefined {
  const kept: unknown = lastKept(session).get();
  if (
    kept &&
    typeof kept === "object" &&
    typeof (kept as { projectSlug?: unknown }).projectSlug === "string" &&
    typeof (kept as { processSlug?: unknown }).processSlug === "string"
  )
    return kept as { projectSlug: string; processSlug: string };
  return undefined;
}

/**
 * Where New case goes off a Project, from the Inbox, My work, or a search (wave 7, review S2;
 * final review SC-4): over the page the reader is on, on the one process they may start, else on
 * the one they last started under while they still may, else in the Project they were last in
 * while they may start there, as Linear's C opens its create on the last team; that Project's one
 * process opens its form, several their choice. `/new` lists every Project's processes only when
 * nothing is remembered.
 */
export function newCaseOffProject(
  startable: readonly {
    project: { id?: string; slug: string };
    processes: readonly { slug: string }[];
  }[],
  /** The reader, whose last process and last Project are remembered. */
  session: Session,
) {
  const lastProject = recall(session, "project");
  const all = startable.flatMap((g) =>
    g.processes.map((p) => ({ projectSlug: g.project.slug, processSlug: p.slug })),
  );
  const last = lastProcess(session);
  const chosen =
    all.length === 1
      ? all[0]
      : all.find((p) => p.projectSlug === last?.projectSlug && p.processSlug === last.processSlug);
  if (chosen) return newCaseOver(chosen.projectSlug, chosen.processSlug);
  const shown = lastProject
    ? startable.find((g) => g.project.id === lastProject && g.processes.length > 0)
    : undefined;
  return shown ? newCaseOver(shown.project.slug) : { to: "/new" as const };
}

/** "New purchase request": the process's name after New, its first letter lowered unless it starts an acronym. */
export const newTitle = (process: string) =>
  `New ${/^[A-Z][a-z]/.test(process) ? (process[0] ?? "").toLowerCase() + process.slice(1) : process}`;

/**
 * New case's target off a Project, read at the press: the processes the reader may start are read
 * then (from the cache when the palette or New case read them), so no page pays for the read; a
 * read that fails goes to `/new`, which reads them again.
 */
export function useNewCaseOffProject(session: Session, projects: readonly Project[]) {
  const queryClient = useQueryClient();
  return async () => {
    try {
      const all = await queryClient.ensureQueryData(organizationProcessList);
      return newCaseOffProject(
        startableAcross(projects, all.items, (p) => mayStartCase(session, p)),
        session,
      );
    } catch {
      return { to: "/new" as const };
    }
  };
}

/**
 * Whether the reader may start a case in a Project other than `projectId`, one with a process
 * that has a version (review minor 9): what New case's Another project leads to. False until the
 * processes are read.
 */
export function useStartsElsewhere(
  session: Session,
  projects: readonly Project[],
  projectId: string,
) {
  const all = useQuery(organizationProcessList).data?.items;
  if (!all) return false;
  return startableAcross(projects, all, (p) => mayStartCase(session, p)).some(
    (g) => g.project.id !== projectId && g.processes.length > 0,
  );
}

/**
 * Whether the reader may start a case in the page's Project, which needs a process, or else enable
 * a template. The case list's loading state reads it too, so it lives outside the route's file:
 * there the router would put the page's code, Insights with it, into the code every page loads.
 */
export function useStartHere() {
  const project = useProject();
  const session = useSession();
  const startable = useQuery(startableProcesses(project.id)).data?.items.length;
  return {
    mayStart: !!startable && mayStartCase(session, project),
    mayEnable: startable === 0 && mayRun(session, "enable-template", project.id),
  };
}
