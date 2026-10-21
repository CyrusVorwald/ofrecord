import { type ContextSource, contextLinkWords, groupBySource } from "@ofrecord/schemas/context";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Input } from "@ofrecord/ui/components/input";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import {
  BoxIcon,
  Building2Icon,
  CloudIcon,
  FileSignatureIcon,
  FolderIcon,
  HardDriveIcon,
  HashIcon,
  LinkIcon,
  type LucideIcon,
  MailIcon,
  PlusIcon,
  SearchIcon,
  TicketIcon,
  UploadIcon,
  UsersIcon,
  VideoIcon,
} from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { FieldProblem } from "@/components/field-problem";
import {
  type MeetingAct,
  MeetingDialogs,
  useMeetingActs,
} from "@/components/meetings/meeting-actions";
import { RowMenu } from "@/components/row-menu";
import { type ContextItem, contextList } from "@/lib/context";
import { formatAge, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import { useWrite } from "@/lib/writes";
import { ContextSearch } from "./context-search";

interface OnCase {
  project_id: string;
  case_id: string;
}

/**
 * Each app's mark on its rows, as Linear's Resources lead each link with its site's icon, so a row
 * says where it lives at a glance; a meeting keeps the meeting's mark whatever carried it.
 */
const sourceIcons: Record<ContextSource, LucideIcon> = {
  teams: UsersIcon,
  outlook: MailIcon,
  slack: HashIcon,
  sharepoint: Building2Icon,
  onedrive: CloudIcon,
  google_drive: FolderIcon,
  box: BoxIcon,
  docusign: FileSignatureIcon,
  servicenow: TicketIcon,
  upload: UploadIcon,
  ofrecord: FolderIcon,
  local: HardDriveIcon,
};
const iconOf = (item: ContextItem) =>
  item.kind === "meeting" ? VideoIcon : sourceIcons[item.source as ContextSource];

/** What the "+" opens: a pasted link, a search, or a meeting act. */
type Adding = "link" | "search" | `meeting:${MeetingAct}`;

/**
 * Everything connected to a case from the apps people use (ADR 0016, section 1; docs/client-architecture.md,
 * Context), at Linear's density: grouped by app, newest first, one row each with its title, who
 * wrote it, and when, the title a link back to its app. Suggestions wait apart above, each with Link
 * and Dismiss. "Link" takes a pasted link. A row's menu unlinks it. A meeting is a row like the
 * others, a link to its page in OfRecord; Add meeting and Link meeting sit beside Link (ADR 0018).
 */
export function ContextList({ at, caseNumber }: { at: OnCase; caseNumber: number }) {
  const session = useSession();
  const listed = useQuery(contextList(at)).data;
  const mayLink = mayRun(session, "link-context", at.project_id);
  const meetingActs = useMeetingActs(at.project_id);
  const [adding, setAdding] = useState<Adding | null>(null);
  if (!listed) return null;
  const groups = groupBySource(listed.items);
  const close = () => setAdding(null);
  return (
    <div className="flex flex-col gap-6">
      <AddToContext
        count={listed.items.length}
        acts={[
          ...(mayLink
            ? [
                { act: "link" as const, label: "Paste a link", icon: LinkIcon },
                { act: "search" as const, label: "Search apps and OfRecord", icon: SearchIcon },
              ]
            : []),
          ...meetingActs.map((m) => ({
            act: `meeting:${m.act}` as const,
            label: m.label,
            icon: m.act === "link" ? LinkIcon : VideoIcon,
          })),
        ]}
        onAct={setAdding}
      />
      {adding === "link" && <LinkForm at={at} onClose={close} />}
      {adding === "search" && <ContextSearch at={at} onClose={close} />}
      <MeetingDialogs
        at={at}
        caseNumber={caseNumber}
        open={adding?.startsWith("meeting:") ? (adding.slice(8) as MeetingAct) : null}
        onClose={close}
      />
      {listed.suggestions.length > 0 && (
        <Suggestions at={at} items={listed.suggestions} mayLink={mayLink} />
      )}
      {groups.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Nothing is connected yet. Paste a link to a thread, a mail, or a document from a connected
          app to bring it into this case.
        </p>
      )}
      {groups.map((group) => (
        <section key={group.source} aria-label={group.words} className="flex flex-col gap-1">
          <h3 className="flex gap-2 px-2 text-xs font-medium text-muted-foreground">
            {group.words}
            <span className="tabular-nums">{group.items.length}</span>
          </h3>
          <ul className="flex flex-col">
            {group.items.map((item) => (
              <li key={`${item.origin}:${item.id}`}>
                <ContextRow at={at} item={item} mayUnlink={mayLink} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {listed.mailbox && (
        <p className="px-2 text-xs text-muted-foreground">
          Forward or copy mail to <span className="font-medium select-all">{listed.mailbox}</span>{" "}
          to add it here.
        </p>
      )}
    </div>
  );
}

/**
 * The tab's head, as Linear's Resources section heads itself: how many items, and one "+" that
 * opens what can be added, so no control waits at rest beside the list.
 */
function AddToContext({
  count,
  acts,
  onAct,
}: {
  count: number;
  acts: { act: Adding; label: string; icon: LucideIcon }[];
  onAct: (act: Adding) => void;
}) {
  return (
    <div className="flex items-center gap-2 px-2">
      <h3 className="flex gap-2 text-xs font-medium text-muted-foreground">
        Connected
        <span className="tabular-nums">{count}</span>
      </h3>
      {acts.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                touch
                className="ml-auto text-muted-foreground"
                aria-label="Add to the case's context"
              >
                <PlusIcon aria-hidden />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            {acts.map(({ act, label, icon: Icon }) => (
              <DropdownMenuItem key={act} onClick={() => onAct(act)}>
                <Icon aria-hidden />
                {label}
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

/**
 * Who wrote it, folded away on a phone, and "outside" when it was written outside the organization,
 * which stays at every width, since the assistant reads such text as outside text.
 */
function Byline({ item }: { item: ContextItem }) {
  return (
    <span className="flex shrink-0 gap-1 text-muted-foreground">
      <span className="truncate max-md:hidden">{item.author.name}</span>
      {item.outside && (
        <span>
          <span className="max-md:hidden">· </span>outside
        </span>
      )}
    </span>
  );
}

function RowBody({ item }: { item: ContextItem }) {
  const Icon = iconOf(item);
  return (
    <>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{item.title}</span>
      <Byline item={item} />
      <time
        dateTime={item.occurred_at}
        title={formatDateTime(item.occurred_at)}
        className="ml-auto shrink-0 text-muted-foreground tabular-nums"
      >
        {formatAge(item.occurred_at)}
      </time>
    </>
  );
}

/** One item's row: a link back to its app when it has one; a menu to unlink a connector's item. */
function ContextRow({
  at,
  item,
  mayUnlink,
}: {
  at: OnCase;
  item: ContextItem;
  mayUnlink: boolean;
}) {
  const unlink = useWrite("unlink-context", { invalidates: [keys.context(at.case_id)] });
  const { projectSlug } = useParams({ strict: false });
  const inner = <RowBody item={item} />;
  let body = <div className={rowClasses}>{inner}</div>;
  if (item.url)
    body = (
      <a href={item.url} target="_blank" rel="noopener noreferrer" className={rowClasses}>
        {inner}
      </a>
    );
  else if (item.origin === "meeting" && projectSlug)
    body = (
      <Link
        to="/projects/$projectSlug/cases/$caseId/meetings/$meetingId"
        params={{ projectSlug, caseId: at.case_id, meetingId: item.id }}
        className={rowClasses}
      >
        {inner}
      </Link>
    );
  if (item.origin !== "context_item" || !mayUnlink) return body;
  return (
    <RowMenu
      label={item.title}
      actions={[
        {
          id: "unlink",
          label: "Remove from case",
          scope: "row",
          kind: "soft",
          destructive: true,
          run: () => unlink.mutate({ ...at, context_item_id: item.id }),
        },
      ]}
      render={<div />}
    >
      {body}
    </RowMenu>
  );
}

/** Suggestions a rule made, each with why, Link, and Dismiss, apart from what is linked. */
function Suggestions({
  at,
  items,
  mayLink,
}: {
  at: OnCase;
  items: ContextItem[];
  mayLink: boolean;
}) {
  const invalidates = [keys.context(at.case_id)];
  const confirm = useWrite("confirm-context", { invalidates });
  const dismiss = useWrite("unlink-context", { invalidates });
  return (
    <section aria-label="Suggested" className="flex flex-col gap-1">
      <h3 className="px-2 text-xs font-medium text-muted-foreground">
        {contextLinkWords.suggestion}
      </h3>
      <ul className="flex flex-col">
        {items.map((item) => (
          <li key={item.id} className={rowClasses}>
            <RowBody item={item} />
            {mayLink && (
              <span className="flex shrink-0 gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  touch
                  aria-label={`Link ${item.title}`}
                  onClick={() => confirm.mutate({ ...at, context_item_id: item.id })}
                >
                  Link
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  touch
                  aria-label={`Dismiss ${item.title}`}
                  onClick={() => dismiss.mutate({ ...at, context_item_id: item.id })}
                >
                  Dismiss
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {items[0]?.linked.rule && (
        <p className="px-2 text-xs text-muted-foreground">{items[0].linked.rule}</p>
      )}
    </section>
  );
}

/** One field for a pasted link; the server says what it found or why not. */
function LinkForm({ at, onClose }: { at: OnCase; onClose: () => void }) {
  const id = useId();
  const [url, setUrl] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const link = useWrite("link-context", { invalidates: [keys.context(at.case_id)] });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(undefined);
    link.mutate(
      { ...at, url },
      {
        onSuccess: () => {
          setUrl("");
          onClose();
        },
        onError: (error) => setProblem(error.message),
      },
    );
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Input
          id={id}
          autoFocus
          aria-label="Link to an item in a connected app"
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-error` : undefined}
          placeholder="Paste a link"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="max-w-md"
        />
        <Button type="submit" size="sm" touch disabled={!url.trim() || link.isPending}>
          {link.isPending ? "Linking" : "Link"}
        </Button>
        <Button type="button" variant="ghost" size="sm" touch onClick={onClose}>
          Cancel
        </Button>
      </div>
      <FieldProblem id={id} problem={problem} alert />
    </form>
  );
}
