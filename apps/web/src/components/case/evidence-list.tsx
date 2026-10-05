import type { EvidenceItem } from "@ofrecord/schemas";
import { Badge } from "@ofrecord/ui/components/badge";
import { Button } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { Tip } from "@ofrecord/ui/components/tip";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useSearch } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import { ActorName } from "@/components/actor-name";
import { ErrorMessage } from "@/components/error-message";
import type { CaseSearch } from "@/lib/case";
import { canOpen, useDownload, versionLink } from "@/lib/files";
import { formatDate } from "@/lib/format";

/**
 * Evidence grouped as the emailed page groups it: what was added toward no requirement first, then
 * toward each requirement under its name, documents before other items. A document the reader can
 * see opens in the page by its name, and downloads beside it; while it is open its row is marked and
 * its link, as the router marks a link to the page shown, is `aria-current="page"`. `added` shows
 * who added each item and when, and the group of the requirement `within` names, the one shown,
 * goes without its name. The item `fresh` names, just added by the reader, is marked so.
 */
export function EvidenceList({
  items,
  requirements,
  added = false,
  within,
  fresh,
}: {
  items: EvidenceItem[];
  requirements: { id: string; name: string }[];
  added?: boolean;
  within?: string;
  fresh?: string | undefined;
}) {
  const groups = [{ id: null, name: null }, ...requirements].flatMap((group) => {
    const toward = items
      .filter((item) => item.requirement_id === group.id)
      .sort((a, b) => Number(b.kind === "document") - Number(a.kind === "document"));
    return toward.length ? [{ ...group, items: toward }] : [];
  });
  return (
    <div className="flex flex-col gap-4">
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
              <EvidenceRow key={item.id} item={item} added={added} fresh={item.id === fresh} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function EvidenceRow({
  item,
  added,
  fresh,
}: {
  item: EvidenceItem;
  added: boolean;
  fresh: boolean;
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
              to="."
              search={(prev) => ({ ...prev, file: item.id })}
              data-file-link={item.id}
              className={cn(
                nameClass,
                "rounded-sm underline decoration-muted-foreground/50 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-md:py-3",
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
          {item.document_type_name && <span>{item.document_type_name}</span>}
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
        {download.error && <ErrorMessage error={download.error} />}
      </div>
      {openable && (
        <Tip label="Download">
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={download.isPending}
            focusableWhenDisabled
            aria-busy={download.isPending || undefined}
            aria-label={`Download ${name}`}
            onClick={() => download.mutate(versionLink(item.document_version_id))}
            touch
            className="shrink-0"
          >
            {download.isPending ? <Spinner aria-hidden /> : <DownloadIcon aria-hidden />}
          </Button>
        </Tip>
      )}
    </li>
  );
}
