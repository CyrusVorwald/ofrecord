import type { PageKind } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { FileTextIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { ActorName } from "@/components/actor-name";
import { apiFetch } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { uuidv7 } from "@/lib/ids";
import { keys } from "@/lib/keys";
import { outlinesOf, type PageListItem, pageKindLabels, pageList } from "@/lib/pages";
import { mayRun, useSession } from "@/lib/session";

interface OnCase {
  project_id: string;
  case_id: string;
}

/** What a row says beside its title: who is editing it, or the Version it was frozen into. */
function standing(page: PageListItem, me: string) {
  if (page.writer_actor_id && page.writer_actor_id !== me)
    return (
      <>
        <ActorName id={page.writer_actor_id} /> is editing
      </>
    );
  if (page.frozen_version_number !== null)
    return page.frozen_revision_id === page.head_revision_id
      ? `Frozen as version ${page.frozen_version_number}`
      : `Changed since version ${page.frozen_version_number}`;
  return `Started ${formatDate(page.created_at)}`;
}

/** The kinds a new page may be, as the menu offers them. */
const kinds = Object.keys(pageKindLabels) as PageKind[];

/**
 * A case's pages (docs/client-architecture.md, Pages and references), at the density of its other
 * lists: each its title, its kind, and who is editing it or the Version it was frozen into; New
 * page offers the kinds. Outlines join the menu with the Process versions that carry them.
 */
export function PagesList({ at, processVersionId }: { at: OnCase; processVersionId?: string }) {
  const session = useSession();
  const pages = useQuery(pageList(at)).data?.items;
  const outlines =
    useQuery({ ...outlinesOf(at.project_id, processVersionId ?? ""), enabled: !!processVersionId })
      .data ?? [];
  const { projectSlug } = useParams({ strict: false });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [starting, setStarting] = useState(false);
  const mayStart = mayRun(session, "create-page", at.project_id);
  const start = async (kind: PageKind, outline?: { id: string; name: string }) => {
    setStarting(true);
    try {
      const page = await apiFetch("create-page", {
        ...at,
        id: uuidv7(),
        kind,
        title: outline?.name ?? pageKindLabels[kind],
        ...(outline ? { outline_id: outline.id } : {}),
      });
      queryClient.setQueryData(keys.page(at.case_id, page.id), page);
      void queryClient.invalidateQueries({ queryKey: keys.pages(at.case_id) });
      if (projectSlug)
        await navigate({
          to: "/projects/$projectSlug/cases/$caseId/pages/$pageId",
          params: { projectSlug, caseId: at.case_id, pageId: page.id },
        });
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      {pages && pages.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No pages yet. Write a determination, memo, or minutes here, and freeze it as evidence.
        </p>
      )}
      {pages && pages.length > 0 && (
        <ul className="flex flex-col">
          {pages.map((page) => (
            <li key={page.id}>
              <PageRow page={page} projectSlug={projectSlug} me={session.actor.id} />
            </li>
          ))}
        </ul>
      )}
      {mayStart && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button touch variant="ghost" size="sm" className="self-start" disabled={starting} />
            }
          >
            <PlusIcon aria-hidden />
            New page
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-44">
            {outlines.map((o) => (
              <DropdownMenuItem key={o.id} onClick={() => void start(o.kind, o)}>
                {o.name}
              </DropdownMenuItem>
            ))}
            {outlines.length > 0 && <DropdownMenuSeparator />}
            {kinds.map((kind) => (
              <DropdownMenuItem key={kind} onClick={() => void start(kind)}>
                {pageKindLabels[kind]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

const rowClasses =
  "flex min-h-9 items-center gap-3 rounded-md px-2 text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11";

/** One page's row: a link to it once the Project's address is known. */
function PageRow({
  page,
  projectSlug,
  me,
}: {
  page: PageListItem;
  projectSlug: string | undefined;
  me: string;
}) {
  const inner = (
    <>
      <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{page.title}</span>
      <span className="shrink-0 text-muted-foreground">{pageKindLabels[page.kind]}</span>
      <span className="ml-auto shrink-0 truncate text-muted-foreground">{standing(page, me)}</span>
    </>
  );
  if (!projectSlug) return <div className={rowClasses}>{inner}</div>;
  return (
    <Link
      to="/projects/$projectSlug/cases/$caseId/pages/$pageId"
      params={{ projectSlug, caseId: page.case_id, pageId: page.id }}
      className={rowClasses}
    >
      {inner}
    </Link>
  );
}
