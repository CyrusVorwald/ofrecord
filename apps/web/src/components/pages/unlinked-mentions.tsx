import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type RefObject, useState } from "react";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { Pending } from "@/components/error-message";
import { useRested } from "@/hooks/use-rested";
import { apiFetch, type Output } from "@/lib/api";
import { citationKinds } from "@/lib/citations";
import { counted } from "@/lib/format";
import { keys } from "@/lib/keys";

type Mention = Output<"find-unlinked-mentions">["items"][number];

/** A block's text as the names are looked for in it, with the spans already linked. */
export interface MentionBlock {
  id: string;
  text: string;
  linked: { start: number; end: number }[];
}

/** What an editor gives for finding and linking names: its text by block, and linking in place. */
export interface MentionSource {
  mentionBlocks(): MentionBlock[];
  /** Links one mention where it stands, if its words are still there; answers whether it did. */
  linkMention(mention: Mention): boolean;
}

/** How long typing must rest before the names are looked for again. */
const LOOK_AFTER_MS = 1_000;

/**
 * A short key for the blocks, a 32-bit FNV-1a over their ids, texts and linked spans, so the query's
 * key is a few characters and the cache never hashes a page's whole text.
 */
function hashOf(blocks: readonly MentionBlock[]): string {
  let hash = 0x811c9dc5;
  const text = JSON.stringify(blocks.map((b) => [b.id, b.text, b.linked]));
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

/**
 * Unlinked mentions (ADR 0016, section 2), as Obsidian lists them under the backlinks: the names in
 * the text that could be linked, matched whole and exactly but for case, folded under their count
 * and quiet until opened; each is linked only when the writer presses Link, never by itself. The
 * names are looked for once the text has rested, as a query on that text; a look that fails says
 * why in the fold's place.
 */
export function UnlinkedMentions({
  at,
  source,
  blocks,
  enabled,
}: {
  at: { project_id: string; case_id: string };
  source: RefObject<MentionSource | null>;
  /** The editor's text by block, set on each edit, as the editor is made, and as its text is set. */
  blocks: readonly MentionBlock[];
  enabled: boolean;
}) {
  const rested = useRested(blocks, LOOK_AFTER_MS);
  const asks = enabled && rested.some((b) => b.text.trim() !== "");
  const read = useQuery({
    queryKey: keys.unlinkedMentions(at.case_id, hashOf(rested)),
    queryFn: ({ signal }) =>
      apiFetch(
        "find-unlinked-mentions",
        { project_id: at.project_id, case_id: at.case_id, blocks: [...rested] },
        { signal },
      ),
    enabled: asks,
    staleTime: 0,
    // The list stays as it was while the newer text is looked at.
    placeholderData: keepPreviousData,
  });
  // Those linked here leave the list at once, until the next look answers.
  const [gone, setGone] = useState<{ from: unknown; items: Mention[] }>({
    from: undefined,
    items: [],
  });
  if (!asks) return null;
  if (read.error) return <Pending error={read.error} what="unlinked mentions" />;
  const items = (read.data?.items ?? []).filter(
    (m) => !(gone.from === read.data && gone.items.includes(m)),
  );
  if (items.length === 0) return null;
  const link = (m: Mention) => {
    if (!source.current?.linkMention(m)) return;
    setGone((was) => ({
      from: read.data,
      items: was.from === read.data ? [...was.items, m] : [m],
    }));
  };
  return (
    <Collapsible>
      <DisclosureTrigger>{counted(items.length, "unlinked mention")}</DisclosureTrigger>
      <CollapsibleContent className="pt-2">
        <ul className="flex flex-col gap-1 text-sm">
          {items.map((m) => (
            <li
              key={`${m.block_id}-${m.start}-${m.target.target_id}`}
              className="flex min-h-9 items-center gap-3 pointer-coarse:min-h-11"
            >
              <span className="min-w-0 truncate">
                <span className="font-medium">{m.text}</span>
                <span className="text-muted-foreground">
                  {" "}
                  {m.target.label} · {citationKinds[m.target.target_kind].many}
                </span>
              </span>
              <Button
                touch
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() => link(m)}
                aria-label={`Link ${m.text} to ${m.target.label}`}
              >
                Link
              </Button>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
