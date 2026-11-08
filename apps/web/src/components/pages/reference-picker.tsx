import type { ReferenceAttrs, ReferenceTargetKind } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Extension, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import { useRef, useState } from "react";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { type Suggesting, SuggestionList, useSuggestionMenu } from "@/components/suggestion-menu";
import { citationKinds } from "@/lib/citations";
import { counted, noun } from "@/lib/format";
import { type ReferenceTarget, referenceTargets, referenceTargetText } from "@/lib/pages";

interface OnCase {
  project_id: string;
  case_id: string;
}

const order = Object.keys(citationKinds) as ReferenceTargetKind[];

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
    ...(target.href ? { href: target.href } : {}),
  };
}

/** What the picker lists while "[[" or "@" is typed: the matching targets the writer may read. */
function useTargets(at: OnCase, query: string | null) {
  return useQuery({ ...referenceTargets(at, query ?? ""), enabled: query !== null }).data?.items;
}

/**
 * Choosing what to quote (docs/client/pages.md, Pages and references): the target's text is
 * shown, the writer selects a passage, and the quote is that passage exactly, never typed. Citing
 * the whole target quotes nothing. A `FormDialog` whose act is Quote passage, with Cite whole
 * beside Cancel.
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
  // The last target asked for stays shown while it closes.
  const [shown, setShown] = useState(target);
  if (target !== null && target !== shown) setShown(target);
  return (
    <FormDialog
      open={target !== null}
      onOpenChange={(open) => !open && onClose()}
      size="lg"
      title={shown?.label ?? ""}
      description="Select the passage to quote, or cite it whole."
    >
      {shown && (
        <Quoting
          key={`${shown.target_kind}:${shown.target_id}:${shown.target_block_id ?? ""}`}
          at={at}
          target={shown}
          open={target !== null}
          onCite={onCite}
        />
      )}
    </FormDialog>
  );
}

function Quoting({
  at,
  target,
  open,
  onCite,
}: {
  at: OnCase;
  target: ReferenceTarget;
  open: boolean;
  onCite: (attrs: ReferenceAttrs) => void;
}) {
  const read = useQuery({
    ...referenceTargetText(at, target.target_kind, target.target_id),
    enabled: open,
  });
  const [span, setSpan] = useState<{ start: number; end: number } | null>(null);
  const text = read.data?.text ?? "";
  const field = useRef<HTMLTextAreaElement>(null);
  // A read-only field: the browser selects in it by mouse and keyboard, and says where. Nothing is
  // picked from "Reading…", which is not the source's text.
  const pick = (field: HTMLTextAreaElement) =>
    setSpan(
      !read.isPending && field.selectionEnd > field.selectionStart
        ? { start: field.selectionStart, end: field.selectionEnd }
        : null,
    );
  // A quote cited, the dialog's draft is cleared, as a form's is once its write lands, so the same
  // source opened again starts with nothing selected; Escape keeps it, as a layer keeps typing.
  const cite = (attrs: ReferenceAttrs) => {
    onCite(attrs);
    setSpan(null);
    field.current?.setSelectionRange(0, 0);
  };
  const quote = () => {
    if (span) cite(referenceTo(target, { ...span, quote: text.slice(span.start, span.end) }));
  };
  return (
    <DialogForm
      form={{ handleSubmit: quote, reset: () => setSpan(null) }}
      label={`Quote ${target.label}`}
      act="Quote passage"
      pending={false}
      actProps={{ disabled: span === null || read.isPending }}
      secondary={
        <Button type="button" variant="outline" touch onClick={() => cite(referenceTo(target))}>
          Cite whole
        </Button>
      }
    >
      <textarea
        ref={field}
        readOnly
        aria-label={`Text of ${target.label}`}
        value={read.isPending ? "Reading…" : text}
        onSelect={(event) => pick(event.currentTarget)}
        onKeyUp={(event) => pick(event.currentTarget)}
        onMouseUp={(event) => pick(event.currentTarget)}
        rows={12}
        className="w-full resize-none rounded-md border bg-muted/40 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {span ? `Quoting ${span.end - span.start} characters.` : "Nothing selected."}
      </p>
    </DialogForm>
  );
}

/** The picker while "[[" or "@" is typed: what follows it, where, and what it replaces. */
interface Picking extends Suggesting {
  range: Range;
}

/**
 * Citing from an editor (docs/client/pages.md, Pages and references): "[[" as Obsidian links,
 * or "@" where it mentions no one, opens a menu of what the writer may read, grouped by kind, a
 * suggestion menu (`useSuggestionMenu`). The menu reads the targets (`CitePopover`), so an editor
 * that cites nothing reads nothing. `onChoose` must read only refs and state setters, since the editor keeps the first trigger it
 * is given.
 */
export function useCiting(
  listId: string,
  onChoose: (target: ReferenceTarget, range: Range) => void,
) {
  const menu = useSuggestionMenu<Picking, ReferenceTarget>(listId, (target, p) =>
    onChoose(target, p.range),
  );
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
            render: menu.render((p) => ({
              query: p.query,
              rect: () => p.clientRect?.() ?? null,
              range: p.range,
            })),
          }),
        ];
      },
    });
  return { menu, trigger };
}

export type Citing = ReturnType<typeof useCiting>;

/** The citing menu, beside the caret; focus stays in the editor, the chosen target its active option. */
export function CitePopover({ at, citing }: { at: OnCase; citing: Citing }) {
  const targets = useTargets(at, citing.menu.last?.query ?? null);
  return (
    <SuggestionList
      menu={citing.menu}
      groups={
        targets &&
        grouped(targets).map((g) => ({ label: citationKinds[g.kind].many, items: g.items }))
      }
      label="Cite"
      listLabel="What you can cite"
      reading="Reading…"
      empty="Nothing you can read matches."
      count={(n) => `${counted(n, "source")} ${noun(n, "matches", "match")}.`}
      itemKey={(t) => `${t.target_kind}:${t.target_id}:${t.target_block_id ?? ""}`}
      className="w-80"
    >
      {(target) => (
        <>
          <span className="truncate">{target.label}</span>
          {target.detail && (
            <span className="truncate text-xs text-muted-foreground">{target.detail}</span>
          )}
        </>
      )}
    </SuggestionList>
  );
}
