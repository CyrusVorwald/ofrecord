import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { type RefObject, useEffect, useState } from "react";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { apiFetch, type Output } from "@/lib/api";
import { citationKinds } from "@/lib/citations";

type Mention = Output<"find-unlinked-mentions">["items"][number];

/** What an editor gives for finding and linking names: its text by block, and linking in place. */
export interface MentionSource {
  mentionBlocks(): { id: string; text: string; linked: { start: number; end: number }[] }[];
  /** Links one mention where it stands, if its words are still there; answers whether it did. */
  linkMention(mention: Mention): boolean;
}

/** How long typing must rest before the names are looked for again. */
const LOOK_AFTER_MS = 1_000;

/**
 * Unlinked mentions (ADR 0016, section 2), as Obsidian lists them under the backlinks: the names in
 * the text that could be linked, matched whole and exactly but for case, folded under their count
 * and quiet until opened; each is linked only when the writer presses Link, never by itself.
 */
export function UnlinkedMentions({
  at,
  source,
  edits,
  enabled,
}: {
  at: { project_id: string; case_id: string };
  source: RefObject<MentionSource | null>;
  /** Changes on every edit, so the names are looked for again once typing rests. */
  edits: number;
  enabled: boolean;
}) {
  const [items, setItems] = useState<Mention[]>([]);
  useEffect(() => {
    if (!enabled) return;
    void edits;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const blocks = source.current?.mentionBlocks() ?? [];
      if (blocks.every((b) => b.text.trim() === "")) return setItems([]);
      apiFetch(
        "find-unlinked-mentions",
        { project_id: at.project_id, case_id: at.case_id, blocks },
        { signal: controller.signal },
      ).then(
        (found) => setItems(found.items),
        () => {},
      );
    }, LOOK_AFTER_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [at.project_id, at.case_id, source, edits, enabled]);
  if (!enabled || items.length === 0) return null;
  const link = (m: Mention) => {
    if (source.current?.linkMention(m)) setItems((now) => now.filter((x) => x !== m));
  };
  return (
    <Collapsible>
      <DisclosureTrigger>
        {items.length === 1 ? "1 unlinked mention" : `${items.length} unlinked mentions`}
      </DisclosureTrigger>
      <CollapsibleContent className="pt-2">
        <ul className="flex flex-col gap-1 text-sm">
          {items.map((m) => (
            <li
              key={`${m.block_id}-${m.start}-${m.target.target_id}`}
              className="flex min-h-9 items-center gap-3 max-md:min-h-11"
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
