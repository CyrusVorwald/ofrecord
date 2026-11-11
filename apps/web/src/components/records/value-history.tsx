import { channelWords } from "@ofrecord/schemas/channel-words";
import { Button } from "@ofrecord/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { ChevronRightIcon, HistoryIcon } from "lucide-react";
import { useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { AnchoredLayer } from "@/components/anchored-form";
import { Pending } from "@/components/error-message";
import { ShowMore } from "@/components/show-more";
import { textLink } from "@/components/tab-link";
import { formatAgo, formatInstant } from "@/lib/format";
import { type Act, actsOf, listed, madeIt } from "@/lib/history-groups";
import { useHeld } from "@/lib/pending";
import { projectList, recordHistory } from "@/lib/tables";
import { RecordLink } from "./record-table";

/**
 * How a value came, after a space, as a history line ends: a client by the name the server sends,
 * and nothing where `channelWords` says nothing (the web app, the System, a Check, an App).
 */
const how = (v: HistoryRow | undefined) => {
  const words = v ? channelWords(v.channel, v.client_name) : "";
  return words && ` ${words}`;
};

type HistoryRow = ReturnType<typeof useHistory>["rows"][number];

/**
 * The import that wrote a value, after "by import", a link to its page (records-lists RL-6), so its
 * Undo is found from the record; its file name alone where the page has no object to link under.
 */
function ImportLink({ value }: { value: HistoryRow | undefined }) {
  const params = useParams({ strict: false }) as { projectSlug?: string; objectSlug?: string };
  const job = value?.import;
  if (!job) return null;
  if (!params.projectSlug || !params.objectSlug) return <span>{job.file_name}</span>;
  return (
    <Link
      to="/projects/$projectSlug/objects/$objectSlug/imports/$importId"
      params={{ projectSlug: params.projectSlug, objectSlug: params.objectSlug, importId: job.id }}
      className={textLink}
    >
      {job.file_name}
    </Link>
  );
}

/** The record's value history, newest first, 50 at a time, as `get-record-history` answers it. */
function useHistory(recordId: string, asOf: string | undefined, attribute?: string) {
  const query = useInfiniteQuery(
    recordHistory.infiniteListOptions({
      record_id: recordId,
      ...(asOf ? { as_of: asOf } : {}),
      // One value's own history is read on the server, so every value it held is there (M2).
      ...(attribute ? { attribute } : {}),
      limit: 50,
    }),
  );
  const slugById = useQuery({
    ...projectList,
    select: (page) => new Map(page.items.map((p) => [p.id, p.slug])),
  }).data;
  return { query, rows: query.data?.pages.flatMap((page) => page.items) ?? [], slugById };
}

/** How many acts show before Show all history. */
const SHOWN = 2;

/**
 * A record's history as acts (docs/client/objects-and-records.md, Objects and records; wave 7): each line
 * one person's change, "Avery Admin created this record through the API" or "Riley Requester
 * changed Amount and Category", with how long ago, the exact instant a link to the record as it
 * stood then; each opens to the values it set, so nothing in between is hidden. The latest two
 * show, then Show all history (product principle 9: audit surfaces appear when asked for).
 */
export function ValueHistory({
  recordId,
  createdAt,
  asOf,
  projectSlug,
}: {
  recordId: string;
  createdAt: string;
  asOf: string | undefined;
  projectSlug: string;
}) {
  const { query, rows, slugById } = useHistory(recordId, asOf);
  const [all, setAll] = useState(false);
  const held = useHeld(query.data);
  if (!held) return <Pending error={query.error} what="history" lines={4} />;
  const acts = actsOf(rows);
  const shown = all ? acts : acts.slice(0, SHOWN);
  return (
    <div className="flex flex-col gap-2">
      <ol aria-label="History" className="flex flex-col">
        {shown.map((act) => (
          <ActLine
            key={act.key}
            act={act}
            made={madeIt(act, createdAt)}
            projectSlug={projectSlug}
            caseProject={
              act.values[0]?.project_id ? slugById?.get(act.values[0].project_id) : undefined
            }
          />
        ))}
      </ol>
      {all ? (
        <ShowMore pages={query} variant="ghost" />
      ) : (
        (acts.length > SHOWN || query.hasNextPage) && (
          <Button
            variant="ghost"
            size="sm"
            touch
            className="self-start text-muted-foreground"
            onClick={() => setAll(true)}
          >
            Show all history
          </Button>
        )
      )}
    </div>
  );
}

/** One act: who did what, how, when, and in which case, opening to the values it set. */
function ActLine({
  act,
  made,
  projectSlug,
  caseProject,
}: {
  act: Act<HistoryRow>;
  made: boolean;
  projectSlug: string;
  caseProject: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const caseNumber = act.values[0]?.case_number;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={<li className="flex flex-col py-1.5" />}
    >
      <p className="flex flex-wrap items-baseline gap-x-1.5 text-sm">
        <CollapsibleTrigger className="-ml-1 flex items-baseline gap-1 rounded-sm px-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3.5 self-center text-muted-foreground", open && "rotate-90")}
          />
          <span>
            <span className="font-medium">
              <ActorName id={act.actor} />
            </span>{" "}
            {made ? "created this record" : <>changed {listed(act.attributes)}</>}
            {how(act.values[0])}
          </span>
        </CollapsibleTrigger>
        <ImportLink value={act.values[0]} />
        {act.caseId && caseProject && (
          <Link
            to="/projects/$projectSlug/cases/$caseId"
            params={{ projectSlug: caseProject, caseId: act.caseId }}
            className={cn(textLink, "text-muted-foreground")}
          >
            in Case {caseNumber}
          </Link>
        )}
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
        <Link
          to="."
          search={{ as_of: act.at }}
          title={formatInstant(act.at)}
          aria-label={`The record as of ${formatInstant(act.at)}`}
          className={cn(textLink, "text-muted-foreground")}
        >
          <time dateTime={act.at}>{formatAgo(act.at)}</time>
        </Link>
      </p>
      <CollapsibleContent render={<ul className="mt-1 ml-5 flex flex-col gap-1 border-l pl-3" />}>
        {act.values.map((v) => (
          <li key={v.id} className="flex flex-wrap gap-x-2 text-sm">
            <span className="text-muted-foreground">{v.attribute_name}</span>
            <ValueText value={v} projectSlug={projectSlug} />
            {v.active_until && (
              <span className="text-xs text-muted-foreground">
                until <time dateTime={v.active_until}>{formatInstant(v.active_until)}</time>
              </span>
            )}
          </li>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A value as the server words it, a reference a link to the record it names. */
function ValueText({ value, projectSlug }: { value: HistoryRow; projectSlug: string }) {
  return value.reference ? (
    <RecordLink reference={value.reference} projectSlug={projectSlug}>
      {value.text}
    </RecordLink>
  ) : (
    <span className="wrap-anywhere">{value.text}</span>
  );
}

/**
 * One value's history, one gesture from it (Attio's View edit history): a clock beside the value,
 * shown on hover and focus, opens every value the attribute held, newest first, with from when,
 * until when or Current, who set it and how, and its case; a value no longer held offers Use this
 * value, the same write as editing it in place. As of an instant, each "from" links there too.
 */
export function AttributeHistory({
  recordId,
  slug,
  name,
  projectSlug,
  asOf,
  onUse,
  open,
  onOpenChange,
  returnTo,
}: {
  recordId: string;
  slug: string;
  name: string;
  projectSlug: string;
  /**
   * The value's own control, where focus returns on a phone, where the value's menu opened it and
   * no clock did (review M2): never the control focused last, which may be a field elsewhere.
   */
  returnTo: () => HTMLElement | null;
  /** As of an instant, the values it had held by then. */
  asOf?: string | undefined;
  /** Sets the attribute to an earlier value; absent where the reader may not, or it holds several. */
  onUse?: ((value: unknown) => void) | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const medium = !useIsMobile();
  const leaving = useRef(false);
  const values = open && (
    <AttributeValues
      onLeave={() => {
        leaving.current = true;
      }}
      recordId={recordId}
      slug={slug}
      name={name}
      projectSlug={projectSlug}
      asOf={asOf}
      onUse={onUse}
    />
  );
  // From 768 px a popover from the clock beside the value; on a phone the value's menu opens it as
  // a sheet from the foot of the screen, with no clock, which Back closes (CT-7).
  return (
    <AnchoredLayer
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        medium ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`History of ${name}`}
            className="text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
          >
            <HistoryIcon aria-hidden />
          </Button>
        ) : undefined
      }
      title={`History of ${name}`}
      titleHidden
      // No focus back to the value once a link here left the page: the next page puts it on the
      // record's name.
      finalFocus={() => (leaving.current ? false : medium ? null : returnTo())}
      wide
    >
      {values}
    </AnchoredLayer>
  );
}

function AttributeValues({
  recordId,
  slug,
  name,
  projectSlug,
  asOf,
  onUse,
  onLeave,
}: {
  recordId: string;
  slug: string;
  name: string;
  projectSlug: string;
  asOf?: string | undefined;
  onUse?: ((value: unknown) => void) | undefined;
  /** Told when a link in it leaves the page. */
  onLeave?: () => void;
}) {
  const { query, rows: values, slugById } = useHistory(recordId, asOf, slug);
  const held = useHeld(query.data);
  if (!held) return <Pending error={query.error} what="history" lines={3} />;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-medium">History of {name}</p>
      {values.length === 0 ? (
        <p className="text-muted-foreground">Never set.</p>
      ) : (
        <ol className="flex max-h-80 flex-col divide-y overflow-y-auto">
          {values.map((v) => {
            const caseProject = v.project_id ? slugById?.get(v.project_id) : undefined;
            return (
              <li key={v.id} className="flex flex-col gap-0.5 py-2">
                <p className="flex items-baseline justify-between gap-2">
                  <ValueText value={v} projectSlug={projectSlug} />
                  {v.active_until === null ? (
                    <span className="shrink-0 text-xs text-muted-foreground">Current</span>
                  ) : (
                    onUse && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0"
                        onClick={() => onUse(v.value)}
                      >
                        Use this value
                      </Button>
                    )
                  )}
                </p>
                <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                  <span>
                    From{" "}
                    <Link
                      to="."
                      search={{ as_of: v.active_from }}
                      aria-label={`${name} as of ${formatInstant(v.active_from)}`}
                      onClick={onLeave}
                      className={textLink}
                    >
                      <time dateTime={v.active_from}>{formatInstant(v.active_from)}</time>
                    </Link>
                  </span>
                  {v.active_until && (
                    <span>
                      until <time dateTime={v.active_until}>{formatInstant(v.active_until)}</time>
                    </span>
                  )}
                  <span>
                    by <ActorName id={v.created_by_actor_id} />
                    {how(v)} <ImportLink value={v} />
                  </span>
                  {v.case_id && caseProject && (
                    <Link
                      to="/projects/$projectSlug/cases/$caseId"
                      params={{ projectSlug: caseProject, caseId: v.case_id }}
                      className={textLink}
                    >
                      Case {v.case_number}
                    </Link>
                  )}
                </p>
              </li>
            );
          })}
        </ol>
      )}
      <ShowMore pages={query} variant="ghost" />
    </div>
  );
}
