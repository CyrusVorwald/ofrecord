import { type ContextSource, contextLinkWords, groupBySource } from "@ofrecord/schemas/context";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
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
import { Fragment, useId, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage, Pending } from "@/components/error-message";
import { problemAt, TextField } from "@/components/fields";
import { FormDialog } from "@/components/form-dialog";
import {
  type MeetingAct,
  MeetingDialogs,
  useMeetingActs,
} from "@/components/meetings/meeting-actions";
import { RowMenu } from "@/components/row-menu";
import { ApiError } from "@/lib/api";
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
  const read = useQuery(contextList(at));
  const listed = read.data;
  const mayLink = mayRun(session, "link-context", at.project_id);
  const meetingActs = useMeetingActs(at.project_id);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [searchShown, setSearchShown] = useState(false);
  // Never a blank tab: a placeholder while it is read, and why where it cannot be (clarity critique).
  if (!listed) return <Pending error={read.error} what="context" lines={3} />;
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
      {/* Keyed by the case, so a link typed on one never waits in the next one's (review M1). */}
      {mayLink && <LinkForm key={at.case_id} at={at} open={adding === "link"} onClose={close} />}
      {mayLink && (
        <FormDialog
          open={adding === "search"}
          onOpenChange={(open) => !open && close()}
          // What it found goes once it has closed, so its closing frame is not left empty.
          onOpenChangeComplete={(open) => setSearchShown(open)}
          title="Search apps and OfRecord"
          size="lg"
          finalFocus={() => document.getElementById(ADD_CONTEXT)}
        >
          {/* What it finds is held while it is open and gone once it closes. */}
          {(adding === "search" || searchShown) && <ContextSearch at={at} />}
        </FormDialog>
      )}
      <MeetingDialogs
        key={at.case_id}
        at={at}
        caseNumber={caseNumber}
        open={adding?.startsWith("meeting:") ? (adding.slice(8) as MeetingAct) : null}
        onClose={close}
      />
      {/* Every page is read, so the first page's suggestions are here. */}
      {listed.suggestions?.length ? (
        <Suggestions at={at} items={listed.suggestions} mayLink={mayLink} />
      ) : null}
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
                id={ADD_CONTEXT}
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
  "flex min-h-9 items-center gap-3 rounded-md px-2 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11";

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

/**
 * One item's row: a link back to its app when it has one; a menu to unlink a connector's item,
 * whose Remove from case waits while it is sent and, refused, says why under the row, outside the
 * menu's trigger.
 */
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
    <>
      <RowMenu
        label={item.title}
        actions={[
          {
            id: "unlink",
            label: "Remove from case",
            scope: "row",
            kind: "soft",
            destructive: true,
            enabled: !unlink.isPending,
            disabledReason: unlink.isPending ? "Sending" : undefined,
            run: () => {
              unlink.reset();
              unlink.mutate({ ...at, context_item_id: item.id });
            },
          },
        ]}
        render={<div />}
      >
        {body}
      </RowMenu>
      {unlink.error && (
        <div className="px-2 pb-2">
          <ErrorMessage error={unlink.error} />
        </div>
      )}
    </>
  );
}

/** Suggestions by the rule that made them, in the order first seen; a null rule says nothing. */
function byRule(items: ContextItem[]) {
  const groups = new Map<string | null, ContextItem[]>();
  for (const item of items)
    groups.set(item.linked.rule, [...(groups.get(item.linked.rule) ?? []), item]);
  return groups;
}

/**
 * Suggestions a rule made, apart from what is linked, each group of them with the rule that made it
 * beneath, and each row with Link and Dismiss.
 */
function Suggestions({
  at,
  items,
  mayLink,
}: {
  at: OnCase;
  items: ContextItem[];
  mayLink: boolean;
}) {
  return (
    <section aria-label="Suggested" className="flex flex-col gap-1">
      <h3 className="px-2 text-xs font-medium text-muted-foreground">
        {contextLinkWords.suggestion}
      </h3>
      {[...byRule(items)].map(([rule, group]) => (
        <Fragment key={rule === null ? "no rule" : `rule: ${rule}`}>
          <ul className="flex flex-col">
            {group.map((item) => (
              <SuggestionRow key={item.id} at={at} item={item} mayLink={mayLink} />
            ))}
          </ul>
          {rule && <p className="px-2 text-xs text-muted-foreground">{rule}</p>}
        </Fragment>
      ))}
    </section>
  );
}

/**
 * One suggestion, with Link and Dismiss, each its own write, so a send shows on this row alone:
 * "Sending" on the one pressed while both wait, and a refusal under the row, the latest only.
 */
function SuggestionRow({ at, item, mayLink }: { at: OnCase; item: ContextItem; mayLink: boolean }) {
  const invalidates = [keys.context(at.case_id)];
  const confirm = useWrite("confirm-context", { invalidates });
  const dismiss = useWrite("unlink-context", { invalidates });
  const sending = confirm.isPending || dismiss.isPending;
  const send = (write: typeof confirm | typeof dismiss) => {
    confirm.reset();
    dismiss.reset();
    write.mutate({ ...at, context_item_id: item.id });
  };
  const refused = confirm.error ?? dismiss.error;
  return (
    <li className="flex flex-col">
      <div className={rowClasses}>
        <RowBody item={item} />
        {mayLink && (
          <span className="flex shrink-0 gap-1">
            <CommandButton
              write={confirm}
              showError={false}
              size="sm"
              variant="ghost"
              touch
              aria-label={`Link ${item.title}`}
              disabled={sending}
              onClick={() => send(confirm)}
            >
              Link
            </CommandButton>
            <CommandButton
              write={dismiss}
              showError={false}
              size="sm"
              variant="ghost"
              touch
              aria-label={`Dismiss ${item.title}`}
              disabled={sending}
              onClick={() => send(dismiss)}
            >
              Dismiss
            </CommandButton>
          </span>
        )}
      </div>
      {refused && (
        <div className="px-2 pb-2">
          <ErrorMessage error={refused} />
        </div>
      )}
    </li>
  );
}

/** The tab's "+" control, which Paste a link opens beside and every layer returns focus to. */
const ADD_CONTEXT = "add-to-context";
const addAnchor = {
  get current() {
    return document.getElementById(ADD_CONTEXT);
  },
};

/**
 * What the field says of a failed link: why the link cannot be linked, or a problem the server
 * named at it. Every other failure, an ended connection or the server's own, is the popover's.
 */
function linkProblem(error: unknown) {
  const refusal = error instanceof ApiError ? error.refusal : undefined;
  return refusal?.code === "context-link-unknown" || refusal?.code === "context-already-linked"
    ? refusal.message
    : problemAt(error, "url");
}

/**
 * One field for a pasted link, in a popover on the tab's "+" control (a sheet on a phone); the
 * server says what it found or why not.
 */
function LinkForm({ at, open, onClose }: { at: OnCase; open: boolean; onClose: () => void }) {
  const id = useId();
  const [url, setUrl] = useState("");
  const link = useWrite("link-context", { invalidates: [keys.context(at.case_id)] });
  const problem = linkProblem(link.error);
  const form = {
    handleSubmit: () =>
      link.mutateAsync({ ...at, url }).then(() => {
        setUrl("");
        onClose();
      }),
    reset: () => setUrl(""),
  };
  return (
    <AnchoredForm
      open={open}
      onOpenChange={(next) => !next && onClose()}
      anchor={addAnchor}
      title="Paste a link"
      form={form}
      act="Link"
      pending={link.isPending}
      error={problem === undefined ? link.error : null}
    >
      <TextField
        id={id}
        label="Link to an item in a connected app"
        // The popover's title says it; the label stays for screen readers.
        hideLabel
        placeholder="Paste a link"
        value={url}
        onChange={(e) => {
          setUrl(e.target.value);
          // Its problem stands until the link is edited (IN-5).
          if (link.error) link.reset();
        }}
        problem={problem}
        alert
      />
    </AnchoredForm>
  );
}
