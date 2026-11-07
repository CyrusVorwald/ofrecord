import type { EvidenceCheck, EvidenceItem } from "@ofrecord/schemas";
import { Badge } from "@ofrecord/ui/components/badge";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useSearch } from "@tanstack/react-router";
import { CheckIcon } from "lucide-react";
import { ActorName } from "@/components/actor-name";
import { ErrorMessage } from "@/components/error-message";
import type { CaseSearch } from "@/lib/case";
import { canOpen, useDownload, versionLink } from "@/lib/files";
import { formatDate } from "@/lib/format";
import type { AskFor } from "@/lib/return-asks";
import { DownloadButton } from "./download-button";

/**
 * Evidence grouped as the emailed page groups it: what was added toward no requirement first, then
 * toward each requirement under its name, documents before other items. A document the reader can
 * see opens in the page by its name, and downloads beside it; while it is open its row is marked and
 * its link, as the router marks a link to the page shown, is `aria-current="page"`. `added` shows
 * who added each item and when, and the group of the requirement `within` names, the one shown,
 * goes without its name. The item `fresh` names, just added by the reader, is marked so. Each item
 * carries its Checks' results, and `checks`, the requirement's own, follow the items, with the
 * server's `advice` once above the list when any does (A); beside a file toward a requirement in
 * `submitting`, which the reader is asked to submit, they are the requester's sentences. Where the
 * reader may return the requirement with asks (`asking`), a file and a Check's concern about it
 * that the Return may ask about each offer "Ask for this", which adds the ask to the Return, as
 * GitHub's pending comments wait for the review.
 */
export function EvidenceList({
  items,
  requirements,
  added = false,
  within,
  fresh,
  advice,
  checks = [],
  submitting = [],
  asking,
}: {
  items: EvidenceItem[];
  requirements: { id: string; name: string }[];
  added?: boolean;
  within?: string;
  fresh?: string | undefined;
  advice?: string | null;
  checks?: EvidenceCheck[] | undefined;
  submitting?: string[];
  asking?: AskFor | null | undefined;
}) {
  const groups = [{ id: null, name: null }, ...requirements].flatMap((group) => {
    const toward = items
      .filter((item) => item.requirement_id === group.id)
      .sort((a, b) => Number(b.kind === "document") - Number(a.kind === "document"));
    return toward.length ? [{ ...group, items: toward }] : [];
  });
  return (
    <div className="flex flex-col gap-4">
      {advice && [checks, ...items.map((item) => item.checks)].some((c) => c.length > 0) && (
        <p className="text-sm text-pretty text-muted-foreground">{advice}</p>
      )}
      {groups.map((group) => (
        <div key={group.id ?? "case"} className="flex flex-col gap-1">
          {group.name && group.id !== within && (
            <p className="text-sm text-muted-foreground">{group.name}</p>
          )}
          <ul
            aria-label={(group.id !== within && group.name) || undefined}
            className="flex flex-col divide-y"
          >
            {group.items.map((item) => (
              <EvidenceRow
                key={item.id}
                item={item}
                added={added}
                fresh={item.id === fresh}
                requester={submitting.includes(item.requirement_id ?? "")}
                asking={asking}
              />
            ))}
          </ul>
        </div>
      ))}
      <CheckResults checks={checks} requester={submitting.includes(within ?? "")} asking={asking} />
    </div>
  );
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function EvidenceRow({
  item,
  added,
  fresh,
  requester,
  asking,
}: {
  item: EvidenceItem;
  added: boolean;
  fresh: boolean;
  requester: boolean;
  asking: AskFor | null | undefined;
}) {
  const name =
    item.kind === "document"
      ? (item.document_name ?? "A document you cannot see")
      : (item.form_name ?? "Form response");
  const replaced = item.superseded_by_evidence_id !== null;
  const download = useDownload();
  const openable = canOpen(item);
  const open = useSearch({
    strict: false,
    select: (search: CaseSearch) => search.file === item.id,
  });
  const nameClass = replaced ? "text-muted-foreground" : "font-medium";
  return (
    <li
      className={cn(
        "flex items-start gap-3 py-2 text-sm",
        open && "-mx-2 rounded-md bg-muted px-2",
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex flex-wrap items-baseline gap-x-2">
          {openable ? (
            <Link
              {...fileLink(item.id)}
              data-file-link={item.id}
              className={cn(
                nameClass,
                "rounded-sm underline decoration-muted-foreground/50 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-3",
              )}
            >
              {name}
            </Link>
          ) : (
            <span className={nameClass}>{name}</span>
          )}
          {replaced && <span className="text-xs text-muted-foreground">Replaced</span>}
          {fresh && <Badge variant="success">Just added</Badge>}
        </p>
        <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground wrap-anywhere">
          {/* Its type, and how it was set, so a guess the person kept never reads as a rule (B3). */}
          {[item.document_type_name, item.type_sentence].flatMap((text) =>
            text ? [<span key={text}>{text}</span>] : [],
          )}
          {item.kind === "form_response" && item.form_name && <span>Form response</span>}
          {item.file_text && <span>{item.file_text}</span>}
          {item.version_text && <span>{item.version_text}</span>}
          {added && (
            <span>
              Added by <ActorName id={item.created_by_actor_id} />,{" "}
              <time dateTime={item.created_at}>{formatDate(item.created_at)}</time>
            </span>
          )}
        </p>
        {item.stale_sentence && <p className="text-pretty">{item.stale_sentence}</p>}
        {item.superseded_sentence && (
          <p className="text-pretty text-muted-foreground">{item.superseded_sentence}</p>
        )}
        <CheckResults
          checks={item.checks}
          requester={requester}
          muted={replaced}
          asking={askingOf(item, asking)}
        />
        {download.error && <ErrorMessage error={download.error} />}
      </div>
      <FileAsk item={item} asking={askingOf(item, asking)} what={name} />
      {openable && (
        <DownloadButton
          download={download}
          read={versionLink(item.document_version_id)}
          label={`Download ${name}`}
          className="shrink-0"
        />
      )}
    </li>
  );
}

/** The link that opens the document of evidence item `id` on the page shown, the case's or My work's. */
const fileLink = (id: string) =>
  ({ to: ".", search: (prev: CaseSearch) => ({ ...prev, file: id }) }) as const;

/**
 * Each Check's newest result: the requester's sentence to one who submits it, none when it is
 * clear, else the reviewer's sentences and, muted, the Check's track record when the read carries
 * it; muted beside a replaced item.
 */
function CheckResults({ checks, requester, muted = false, asking }: Results) {
  const said = checks.filter((c) => !requester || c.requester_sentence);
  if (said.length === 0) return null;
  return (
    <ul
      aria-label="Checks"
      className={cn("flex flex-col gap-1 pt-1", muted && "text-muted-foreground")}
    >
      {said.map((c) => (
        <li key={c.check_run_id} className="flex flex-col text-pretty">
          {(requester ? [c.requester_sentence] : c.reviewer_sentences).map((sentence) => (
            <span key={sentence}>{sentence}</span>
          ))}
          {c.track_record && <span className="text-muted-foreground">{c.track_record}</span>}
          {asking && !requester && c.result === "concern" && (
            <span>
              <AskForThis asking={asking} about={{ check: c.check_id }} what={c.check_name} />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
type Results = {
  checks: EvidenceCheck[];
  requester: boolean;
  muted?: boolean;
  asking?: AskFor | null | undefined;
};

/** Asks are made about what stands, never about an item a newer one replaced. */
const askingOf = (item: EvidenceItem, asking: AskFor | null | undefined) =>
  item.superseded_by_evidence_id === null ? asking : undefined;

/** "Ask for this" beside a file, about its document type and role, where a Return may ask. */
function FileAsk({
  item,
  asking,
  what,
}: {
  item: EvidenceItem;
  asking: AskFor | null | undefined;
  what: string;
}) {
  if (!asking || !item.document_type_slug) return null;
  const about = { document: item.document_type_slug, ...(item.role ? { role: item.role } : {}) };
  return <AskForThis asking={asking} about={about} what={what} />;
}

/**
 * "Ask for this": adds what it is about to the Return's asks, or takes it off, pressed again. Its
 * place is kept wherever the reader may return with asks, and it shows only once the Return's
 * candidates say it may ask about this, so its arrival moves nothing; its label stays as it is
 * pressed.
 */
function AskForThis({
  asking,
  about,
  what,
}: {
  asking: AskFor;
  about: Parameters<AskFor["can"]>[0];
  what: string;
}) {
  const shown = asking.ready && asking.can(about);
  const asked = shown && asking.asked(about);
  return (
    <Button
      variant="ghost"
      size="xs"
      touch
      aria-pressed={asked}
      aria-label={`Ask for this: ${what}`}
      aria-hidden={!shown || undefined}
      tabIndex={shown ? undefined : -1}
      onClick={() => shown && asking.toggle(about)}
      className={cn(
        "-mx-1 shrink-0 aria-pressed:bg-muted aria-pressed:text-foreground",
        !shown && "invisible",
      )}
    >
      {/* "Asked" once pressed, at the width of the longer label, so it moves nothing (N1). */}
      <span className="grid">
        <span className={cn("col-start-1 row-start-1", asked && "invisible")}>Ask for this</span>
        <span
          aria-hidden
          className={cn("col-start-1 row-start-1 flex items-center gap-1", !asked && "invisible")}
        >
          <CheckIcon aria-hidden className="size-3" />
          Asked
        </span>
      </span>
    </Button>
  );
}
