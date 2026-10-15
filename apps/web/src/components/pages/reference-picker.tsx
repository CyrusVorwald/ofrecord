import type { ReferenceAttrs, ReferenceTargetKind } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import { Popover, PopoverContent } from "@ofrecord/ui/components/popover";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Extension, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion, { type SuggestionProps } from "@tiptap/suggestion";
import { useLayoutEffect, useRef, useState } from "react";
import { type ReferenceTarget, referenceTargets, referenceTargetText } from "@/lib/pages";

interface OnCase {
  project_id: string;
  case_id: string;
}

/** The kinds as the picker groups them, in the order it lists them. */
const targetKindLabels: Record<ReferenceTargetKind, string> = {
  policy_version: "Policies",
  document_version: "Evidence",
  decision: "Decisions",
  case_requirement: "Requirements",
  page_block: "Frozen pages",
  transcript_segment: "Transcripts",
};

const order = Object.keys(targetKindLabels) as ReferenceTargetKind[];

/** The targets matching what follows the trigger, grouped by kind in the picker's order. */
function grouped(items: readonly ReferenceTarget[]) {
  return order
    .map((kind) => ({ kind, items: items.filter((t) => t.target_kind === kind) }))
    .filter((g) => g.items.length > 0);
}

/** A reference to a whole target, or to a span of its text with the quote chosen from it. */
export function referenceTo(
  target: ReferenceTarget,
  span?: { start: number; end: number; quote: string },
): ReferenceAttrs {
  return {
    id: crypto.randomUUID(),
    target_kind: target.target_kind,
    target_id: target.target_id,
    target_version: target.target_version,
    target_block_id: target.target_block_id,
    target_start: span?.start ?? null,
    target_end: span?.end ?? null,
    quote: span?.quote ?? null,
    label: target.label,
  };
}

/** What the picker lists while "[[" or "@" is typed: the matching targets the writer may read. */
function useTargets(at: OnCase, query: string | null) {
  return useQuery({ ...referenceTargets(at, query ?? ""), enabled: query !== null }).data?.items;
}

/**
 * Choosing what to quote (docs/client-architecture.md, Pages and references): the target's text is
 * shown, the writer selects a passage, and the quote is that passage exactly, never typed. Citing
 * the whole target quotes nothing.
 */
export function QuoteDialog({
  at,
  target,
  onCite,
  onClose,
}: {
  at: OnCase;
  target: ReferenceTarget | null;
  onCite: (attrs: ReferenceAttrs) => void;
  onClose: () => void;
}) {
  const read = useQuery({
    ...referenceTargetText(at, target?.target_kind ?? "policy_version", target?.target_id ?? ""),
    enabled: target !== null,
  });
  const [span, setSpan] = useState<{ start: number; end: number } | null>(null);
  const text = read.data?.text ?? "";
  // A read-only field: the browser selects in it by mouse and keyboard, and says where.
  const pick = (field: HTMLTextAreaElement) =>
    setSpan(
      field.selectionEnd > field.selectionStart
        ? { start: field.selectionStart, end: field.selectionEnd }
        : null,
    );
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{target?.label}</DialogTitle>
          <DialogDescription>Select the passage to quote, or cite it whole.</DialogDescription>
        </DialogHeader>
        <textarea
          readOnly
          aria-label={`Text of ${target?.label ?? "the source"}`}
          value={read.isPending ? "Reading…" : text}
          onSelect={(event) => pick(event.currentTarget)}
          onKeyUp={(event) => pick(event.currentTarget)}
          onMouseUp={(event) => pick(event.currentTarget)}
          rows={12}
          className="w-full resize-none rounded-md border bg-muted/40 px-3 py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {span ? `Quoting ${span.end - span.start} characters.` : "Nothing selected."}
        </p>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => target && onCite(referenceTo(target))}
            disabled={target === null}
          >
            Cite whole
          </Button>
          <Button
            onClick={() =>
              target &&
              span &&
              onCite(referenceTo(target, { ...span, quote: text.slice(span.start, span.end) }))
            }
            disabled={span === null}
          >
            Quote passage
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The picker while "[[" or "@" is typed: what follows it, where, and what it replaces. */
interface Picking {
  query: string;
  rect: () => DOMRect | null;
  range: Range;
}

/**
 * Citing from an editor (docs/client-architecture.md, Pages and references): "[[" as Obsidian links,
 * or "@" where it mentions no one, opens a menu of what the writer may read, grouped by kind; Up
 * and Down move, Enter or Tab chooses, Escape closes. The menu reads the targets (`CitePopover`),
 * so an editor that cites nothing reads nothing. `onChoose` must read only refs and state setters,
 * since the editor keeps the first trigger it is given.
 */
export function useCiting(onChoose: (target: ReferenceTarget, range: Range) => void) {
  const [picking, setPicking] = useState<Picking | null>(null);
  const [active, setActive] = useState(0);
  // What the menu shows, in order, which it writes as it draws; the keys read it.
  const shown = useRef<ReferenceTarget[]>([]);
  const latest = useRef({ picking, active });
  useLayoutEffect(() => {
    latest.current = { picking, active };
  });
  const choose = (target: ReferenceTarget, range: Range) => {
    setPicking(null);
    onChoose(target, range);
  };
  const key = (event: KeyboardEvent): boolean => {
    const now = latest.current;
    const flat = shown.current;
    if (!now.picking) return false;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      if (flat.length) setActive((now.active + step + flat.length) % flat.length);
      return true;
    }
    const chosen = flat[now.active];
    if ((event.key === "Enter" || event.key === "Tab") && chosen) {
      choose(chosen, now.picking.range);
      return true;
    }
    return false;
  };
  const open = (p: Picking | null) => {
    if (p && p.query !== latest.current.picking?.query) setActive(0);
    setPicking(p);
  };
  /** The trigger for one character run, an extension the editor is made with. */
  const trigger = (char: string) =>
    Extension.create({
      name: `cite-${char === "@" ? "at" : "brackets"}`,
      addProseMirrorPlugins() {
        return [
          Suggestion({
            editor: this.editor,
            pluginKey: new PluginKey(`cite-${char}`),
            char,
            allowSpaces: true,
            command: () => {},
            render: () => {
              const show = (p: SuggestionProps) =>
                open({ query: p.query, rect: () => p.clientRect?.() ?? null, range: p.range });
              return {
                onStart: show,
                onUpdate: show,
                onExit: () => open(null),
                onKeyDown: ({ event }) => key(event),
              };
            },
          }),
        ];
      },
    });
  return { picking, active, shown, choose, trigger };
}

export type Citing = ReturnType<typeof useCiting>;

/** The citing menu, beside the caret; focus stays in the editor, the chosen target its active option. */
export function CitePopover({
  at,
  citing,
  listId,
}: {
  at: OnCase;
  citing: Citing;
  listId: string;
}) {
  const phone = useIsMobile();
  const { picking, active } = citing;
  const targets = useTargets(at, picking?.query ?? null);
  const groups = grouped(targets ?? []);
  const flat = groups.flatMap((g) => g.items);
  citing.shown.current = flat;
  return (
    <Popover open={picking !== null} modal={false}>
      <PopoverContent
        anchor={{ getBoundingClientRect: () => picking?.rect() ?? new DOMRect() }}
        side={phone ? "top" : "bottom"}
        align="start"
        initialFocus={false}
        finalFocus={false}
        aria-label="Cite"
        className="w-80 gap-0 p-1"
      >
        {flat.length > 0 ? (
          <div id={listId} role="listbox" aria-label="What you can cite">
            {groups.map((group) => (
              // biome-ignore lint/a11y/useSemanticElements: a listbox's options are grouped by role, as the ARIA listbox pattern groups them; a fieldset groups form controls.
              <div key={group.kind} role="group" aria-label={targetKindLabels[group.kind]}>
                <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
                  {targetKindLabels[group.kind]}
                </p>
                {group.items.map((target) => {
                  const i = flat.indexOf(target);
                  return (
                    <div
                      key={`${target.target_kind}:${target.target_id}:${target.target_block_id ?? ""}`}
                      id={`${listId}-${i}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={i === active}
                      onPointerDown={(event) => {
                        event.preventDefault();
                        if (picking) citing.choose(target, picking.range);
                      }}
                      className={cn(
                        "flex min-h-8 cursor-default flex-col justify-center rounded-md px-2 py-1 text-sm max-md:min-h-11",
                        "aria-selected:bg-accent aria-selected:text-accent-foreground",
                      )}
                    >
                      <span className="truncate">{target.label}</span>
                      {target.detail && (
                        <span className="truncate text-xs text-muted-foreground">
                          {target.detail}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        ) : (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">
            {targets ? "Nothing you can read matches." : "Reading…"}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
