import type { EvidenceItem } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { useMutation } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { ActorName } from "@/components/actor-name";
import { ErrorMessage } from "@/components/error-message";
import { ApiError, apiFetch } from "@/lib/api";
import { formatDate } from "@/lib/format";

/**
 * Evidence grouped as the emailed page groups it: what was added toward no requirement first, then
 * toward each requirement under its name, documents before other items. `added` shows who added
 * each item and when.
 */
export function EvidenceList({
  items,
  requirements,
  added = false,
}: {
  items: EvidenceItem[];
  requirements: { id: string; name: string }[];
  added?: boolean;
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
          {group.name && <p className="text-sm text-muted-foreground">{group.name}</p>}
          <ul aria-label={group.name ?? undefined} className="flex flex-col divide-y">
            {group.items.map((item) => (
              <EvidenceRow key={item.id} item={item} added={added} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** A signed link the app may open: its own origin, or an object store over https. */
function checkedLink(url: string): string {
  const link = new URL(url, window.location.href);
  if (link.origin === window.location.origin || link.protocol === "https:") return link.href;
  throw new ApiError(0, {
    error: {
      code: "unreadable",
      message: "The download link is not one the app can open.",
      request_id: null,
    },
  });
}

function EvidenceRow({ item, added }: { item: EvidenceItem; added: boolean }) {
  const name =
    item.kind === "document"
      ? (item.document_name ?? "A document you cannot see")
      : (item.form_name ?? "Form response");
  const replaced = item.superseded_by_evidence_id !== null;
  const download = useMutation({
    mutationFn: (versionId: string) =>
      apiFetch("get-document-version", { document_version_id: versionId }),
    onSuccess: ({ download_url }) => {
      const link = document.createElement("a");
      link.href = checkedLink(download_url);
      link.download = "";
      link.click();
    },
  });
  const versionId = item.document_name ? item.document_version_id : null;
  return (
    <li className="flex items-start gap-3 py-2 text-sm">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className={replaced ? "text-muted-foreground" : "font-medium"}>{name}</span>
          {replaced && <span className="text-xs text-muted-foreground">Replaced</span>}
        </p>
        <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground wrap-anywhere">
          {item.document_type_name && <span>{item.document_type_name}</span>}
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
      {versionId && (
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={download.isPending}
          focusableWhenDisabled
          aria-busy={download.isPending || undefined}
          aria-label={`Download ${name}`}
          onClick={() => download.mutate(versionId)}
          className="shrink-0 max-md:size-11"
        >
          {download.isPending ? <Spinner aria-hidden /> : <DownloadIcon aria-hidden />}
        </Button>
      )}
    </li>
  );
}
