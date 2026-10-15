import {
  citationHref,
  commentMarkdown,
  isCommentLink,
  mentionId,
} from "@ofrecord/schemas/comment-markdown";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { citeLink, parseCiteLink, writeCitation } from "@ofrecord/schemas/page-text";
import { commentClasses } from "@ofrecord/ui/classes/comment";
import { textareaClasses } from "@ofrecord/ui/classes/textarea";
import { Popover, PopoverContent } from "@ofrecord/ui/components/popover";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { type Editor, Extension, getSchema, Node as TiptapNode } from "@tiptap/core";
import Blockquote from "@tiptap/extension-blockquote";
import Bold from "@tiptap/extension-bold";
import Code from "@tiptap/extension-code";
import CodeBlock from "@tiptap/extension-code-block";
import Document from "@tiptap/extension-document";
import HardBreak from "@tiptap/extension-hard-break";
import Italic from "@tiptap/extension-italic";
import Link from "@tiptap/extension-link";
import { BulletList, ListItem, ListKeymap, OrderedList } from "@tiptap/extension-list";
import Mention from "@tiptap/extension-mention";
import Paragraph from "@tiptap/extension-paragraph";
import Strike from "@tiptap/extension-strike";
import Text from "@tiptap/extension-text";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import { type Mark, type Node, type Schema, Slice } from "@tiptap/pm/model";
import { EditorContent, useEditor } from "@tiptap/react";
import type { SuggestionProps } from "@tiptap/suggestion";
import {
  defaultMarkdownSerializer,
  MarkdownParser,
  MarkdownSerializer,
  type MarkdownSerializerState,
} from "prosemirror-markdown";
import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { referenceClasses } from "@/components/pages/reference-classes";
import { CitePopover, useCiting } from "@/components/pages/reference-picker";
import { indexText, textblocks } from "@/components/pages/text-index";
import type { MentionSource } from "@/components/pages/unlinked-mentions";
import "./comment-editor.css";

const classes = (key: keyof typeof commentClasses) => ({
  HTMLAttributes: { class: commentClasses[key] },
});

/**
 * What a comment can hold, as the markdown configuration reads it (decision 1 in DECISIONS.md): no
 * headings, rules, images, or tables. A mention is a node, which each editor gives its menu.
 */
const content = [
  Document,
  Paragraph,
  Text,
  Bold.configure(classes("strong")),
  Italic,
  Strike,
  Code.configure(classes("code")),
  CodeBlock.configure(classes("pre")),
  Blockquote.configure(classes("blockquote")),
  BulletList.configure(classes("ul")),
  OrderedList.configure(classes("ol")),
  ListItem,
  HardBreak,
  Link.configure({
    ...classes("a"),
    openOnClick: false,
    defaultProtocol: "https",
    isAllowedUri: isCommentLink,
    shouldAutoLink: (url) => /^https?:\/\//i.test(url),
  }),
];
/**
 * A citation (ADR 0016, section 2): an atom holding its link and label, stored as
 * `[label](cite:...)`, drawn as a reference is drawn in a page.
 */
const Citation = TiptapNode.create({
  name: "citation",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    href: { default: null, rendered: false },
    label: { default: null, rendered: false },
  }),
  parseHTML: () => [
    {
      tag: "span",
      getAttrs: (el) =>
        el.hasAttribute("data-citation")
          ? { href: el.getAttribute("data-citation"), label: el.textContent }
          : false,
    },
  ],
  renderHTML: ({ node }) => [
    "span",
    { "data-citation": node.attrs.href as string, class: referenceClasses },
    node.attrs.label as string,
  ],
  renderText: ({ node }) => node.attrs.label as string,
});
content.push(Citation);
const schema = getSchema([...content, Mention]);

/** How each markdown token becomes a node or a mark. */
const tokens: ConstructorParameters<typeof MarkdownParser>[2] = {
  paragraph: { block: "paragraph" },
  blockquote: { block: "blockquote" },
  bullet_list: { block: "bulletList" },
  ordered_list: {
    block: "orderedList",
    getAttrs: (token) => ({ start: Number(token.attrGet("start") ?? 1) }),
  },
  list_item: { block: "listItem" },
  code_block: { block: "codeBlock", noCloseToken: true },
  fence: { block: "codeBlock", noCloseToken: true },
  hardbreak: { node: "hardBreak" },
  softbreak: { node: "hardBreak" },
  em: { mark: "italic" },
  strong: { mark: "bold" },
  s: { mark: "strike" },
  code_inline: { mark: "code", noCloseToken: true },
  link: { mark: "link", getAttrs: (token) => ({ href: token.attrGet("href") }) },
  mention: {
    node: "mention",
    getAttrs: (token) => ({ id: mentionId(token), label: token.content }),
  },
  citation: {
    node: "citation",
    getAttrs: (token) => ({ href: citationHref(token), label: token.content }),
  },
};

/** A parser for each schema: a slice must be made of the editor's own node types to be inserted. */
const parsers = new WeakMap<Schema, MarkdownParser>();
function parserFor(into: Schema): MarkdownParser {
  const known = parsers.get(into);
  if (known) return known;
  const made = new MarkdownParser(into, commentMarkdown, tokens);
  parsers.set(into, made);
  return made;
}

const d = defaultMarkdownSerializer.nodes as Record<
  "paragraph" | "blockquote" | "code_block" | "list_item" | "hard_break" | "text",
  MarkdownSerializer["nodes"][string]
>;
const m = defaultMarkdownSerializer.marks as Record<
  "em" | "strong" | "code" | "link",
  MarkdownSerializer["marks"][string]
>;
type Side = (state: MarkdownSerializerState, mark: Mark, parent: Node, index: number) => string;
const link = m.link as { open: Side; close: Side };

const serializer = new MarkdownSerializer(
  {
    paragraph: d.paragraph,
    blockquote: d.blockquote,
    codeBlock: d.code_block,
    bulletList: (state, node) => state.renderList(node, "  ", () => "- "),
    orderedList: (state, node) => {
      const start = (node.attrs.start as number) || 1;
      const width = String(start + node.childCount - 1).length;
      state.renderList(node, " ".repeat(width + 2), (i) => `${start + i}. `.padStart(width + 2));
    },
    listItem: d.list_item,
    hardBreak: d.hard_break,
    text: d.text,
    mention: (state, node) => state.write(mentionMarkdown(node.attrs.label, node.attrs.id)),
    citation: (state, node) => {
      const target = parseCiteLink(node.attrs.href as string);
      state.write(target ? writeCitation(node.attrs.label as string, target) : node.attrs.label);
    },
  },
  {
    bold: m.strong,
    italic: m.em,
    strike: { ...m.em, open: "~~", close: "~~" },
    code: m.code,
    // A bare address, as pasted, is stored bare, since the markdown links it again.
    link: {
      ...m.link,
      open: (...side) => (link.open(...side) === "<" ? "" : "["),
      close: (...side) => link.close(...side).replace(/^>$/, ""),
    },
  },
);

/** The editor's document as markdown, as the server stores it. */
export const toMarkdown = (doc: Node) => serializer.serialize(doc, { tightLists: true });

/** Markdown read into the editor's document by the same configuration that renders it. */
export const fromMarkdown = (text: string, into: Schema = schema): Node =>
  parserFor(into).parse(text);

export interface CommentEditorHandle extends MentionSource {
  /** Replaces what is typed with markdown, as after a failed send. */
  setMarkdown(text: string): void;
}

/** A comment's whole text as one block, for finding names in it. */
const COMMENT_BLOCK = "comment";

/** Replaces a mention's words with a citation of what it names, if they still stand there. */
function citeIn(editor: Editor, m: Parameters<MentionSource["linkMention"]>[0]): boolean {
  const index = indexText(textblocks(editor.state.doc));
  const [from, to] = [index.posAt(m.start), index.posAt(m.end)];
  if (from == null || to == null || editor.state.doc.textBetween(from, to) !== m.text) return false;
  const href = citeLink({ ...m.target, target_start: null, target_end: null });
  return editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, { type: "citation", attrs: { href, label: m.target.label } })
    .run();
}

/** Someone a comment may mention, as `list-case-readers` names them. */
export interface Mentionable {
  actor_id: string;
  display_name: string;
}

/** The people with a word of their name starting with what follows the "@", at most eight. */
export const matching = (people: readonly Mentionable[], query: string): Mentionable[] => {
  const typed = query.toLowerCase();
  return people
    .filter((p) =>
      p.display_name
        .toLowerCase()
        .split(/\s+/)
        .some((word) => word.startsWith(typed)),
    )
    .slice(0, 8);
};

/** The mention menu while "@" is being typed: what follows it, where it is, and how to insert. */
interface MentionMenu {
  query: string;
  rect: () => DOMRect | null;
  insert: (person: Mentionable) => void;
}

/**
 * "[[" in a comment on a case cites what the writer may read there (ADR 0016, section 2), a whole
 * target, inserted as a citation the comment stores as a cite link; a record's comment cites none.
 */
function useCommentCiting(cite: { project_id: string; case_id: string } | undefined) {
  const editor = useRef<ReturnType<typeof useEditor>>(null);
  const menu = useCiting((target, range) =>
    editor.current
      ?.chain()
      .focus()
      .insertContentAt(range, [
        {
          type: "citation",
          attrs: {
            href: citeLink({ ...target, target_start: null, target_end: null }),
            label: target.label,
          },
        },
        { type: "text", text: " " },
      ])
      .run(),
  );
  return { editor, menu, extensions: cite ? [menu.trigger("[[")] : [] };
}

/** The comment field (docs/client-architecture.md, Comments), stored as markdown. */
export function CommentEditor({
  id,
  label,
  describedBy,
  invalid,
  placeholder,
  initial,
  compact = false,
  autoFocus,
  people,
  cite,
  onFocus,
  onEmptyArrowUp,
  onChange,
  onSubmit,
  onEscape,
  ref,
}: {
  id: string;
  label: string;
  describedBy?: string;
  invalid?: boolean;
  placeholder: string;
  initial: string;
  compact?: boolean;
  /** Asked once the editor exists: whether it takes focus then. */
  autoFocus?: () => boolean;
  /** Whom "@" offers, undefined while they are read. */
  people?: readonly Mentionable[] | undefined;
  /** The case whose readable sources "[[" offers to cite; none on a record's comment. */
  cite?: { project_id: string; case_id: string } | undefined;
  onFocus?: () => void;
  /** ArrowUp in the empty field; answers whether it did something. */
  onEmptyArrowUp?: () => boolean;
  onChange: (markdown: string) => void;
  onSubmit: () => void;
  onEscape: () => void;
  ref?: Ref<CommentEditorHandle>;
}) {
  const [menu, setMenu] = useState<MentionMenu | null>(null);
  const [active, setActive] = useState(0);
  // The menu keeps what it showed while it closes.
  const [shownMenu, setShownMenu] = useState(menu);
  const shown = shownMenu && people ? matching(people, shownMenu.query) : [];
  const phone = useIsMobile();
  const listId = `${id}-people`;
  // The keys read the latest callbacks and menu without rebuilding the editor.
  const latest = useRef({ onSubmit, onEscape, onEmptyArrowUp, menu, shown, active });
  useLayoutEffect(() => {
    latest.current = { onSubmit, onEscape, onEmptyArrowUp, menu, shown, active };
  });
  /** Up and Down move through the menu, and Enter or Tab chooses; Escape is the suggestion's own. */
  const menuKey = (event: KeyboardEvent): boolean => {
    const now = latest.current;
    if (!now.menu) return false;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      if (now.shown.length) setActive((now.active + step + now.shown.length) % now.shown.length);
      return true;
    }
    const chosen = now.shown[now.active];
    if ((event.key === "Enter" || event.key === "Tab") && chosen) {
      now.menu.insert(chosen);
      return true;
    }
    return false;
  };
  // While the menu is open, focus stays in the field and the chosen person is its active descendant.
  const activeId = menu && shown[active] ? `${listId}-${active}` : undefined;
  const citing = useCommentCiting(cite);
  const editor = useEditor({
    immediatelyRender: false,
    injectCSS: false,
    content: fromMarkdown(initial).toJSON(),
    extensions: [
      ...content,
      Mention.configure({
        ...classes("mention"),
        suggestion: {
          render: () => {
            const open = (props: SuggestionProps) => {
              const next: MentionMenu = {
                query: props.query,
                rect: () => props.clientRect?.() ?? null,
                insert: (person) =>
                  props.command({ id: person.actor_id, label: person.display_name }),
              };
              setActive(0);
              setMenu(next);
              setShownMenu(next);
            };
            return {
              onStart: open,
              onUpdate: open,
              onExit: () => setMenu(null),
              onKeyDown: ({ event }) => menuKey(event),
            };
          },
        },
      }),
      ...citing.extensions,
      UndoRedo,
      ListKeymap,
      Placeholder.configure({ placeholder }),
      Extension.create({
        name: "commentKeys",
        priority: 1000,
        addKeyboardShortcuts() {
          return {
            "Mod-Enter": () => {
              latest.current.onSubmit();
              return true;
            },
            "Mod-Shift-x": () => this.editor.commands.toggleStrike(),
            // While the menu is open, Escape closes it.
            Escape: () => {
              if (latest.current.menu) return false;
              latest.current.onEscape();
              return true;
            },
            ArrowUp: () => this.editor.isEmpty && (latest.current.onEmptyArrowUp?.() ?? false),
          };
        },
      }),
    ],
    editorProps: {
      attributes: {
        id,
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        "aria-autocomplete": "list",
        ...(describedBy && { "aria-describedby": describedBy }),
        ...(invalid && { "aria-invalid": "true" }),
        ...(menu && { "aria-controls": listId }),
        ...(activeId && { "aria-activedescendant": activeId }),
        class: cn(
          textareaClasses,
          "flex-col gap-2 wrap-anywhere",
          compact ? "min-h-9 max-md:min-h-11 md:group-focus-within:pb-12" : "md:pb-12",
        ),
      },
      clipboardTextParser: (text, _context, _plain, view) =>
        Slice.maxOpen(fromMarkdown(text, view.state.schema).content),
    },
    onUpdate: ({ editor: e }) => onChange(e.isEmpty ? "" : toMarkdown(e.state.doc)),
    onFocus: () => onFocus?.(),
  });
  citing.editor.current = editor;
  // Words set before the editor exists (a read of unsent words that lands while it is being made)
  // are kept, and put in once it does, before focus goes to their end.
  const early = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!editor || early.current === undefined) return;
    editor.commands.setContent(fromMarkdown(early.current, editor.schema));
    early.current = undefined;
  }, [editor]);
  // Asked once the field is on the page, which EditorContent's own effect has done by now.
  const asked = useRef(false);
  useEffect(() => {
    if (!editor || asked.current) return;
    asked.current = true;
    if (autoFocus?.()) editor.commands.focus("end");
  }, [editor, autoFocus]);
  useImperativeHandle(
    ref,
    () => ({
      setMarkdown: (text) => {
        if (editor) editor.commands.setContent(fromMarkdown(text, editor.schema));
        else early.current = text;
      },
      mentionBlocks: () => {
        if (!editor) return [];
        const index = indexText(textblocks(editor.state.doc));
        return [{ id: COMMENT_BLOCK, text: index.text, linked: index.linked }];
      },
      linkMention: (m) => (editor ? citeIn(editor, m) : false),
    }),
    [editor],
  );
  return (
    <>
      <EditorContent editor={editor} />
      <Popover open={menu !== null && people !== undefined} modal={false}>
        <PopoverContent
          anchor={{ getBoundingClientRect: () => shownMenu?.rect() ?? new DOMRect() }}
          // Above the caret on a phone, clear of the keyboard, as Slack's menu sits.
          side={phone ? "top" : "bottom"}
          align="start"
          initialFocus={false}
          finalFocus={false}
          aria-label="Mention"
          className="w-64 gap-0 p-1"
        >
          {shown.length > 0 ? (
            <div id={listId} role="listbox" aria-label="People who can see this case">
              {shown.map((person, i) => (
                <div
                  key={person.actor_id}
                  id={`${listId}-${i}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === active}
                  // Chosen on press, so the field keeps focus.
                  onPointerDown={(event) => {
                    event.preventDefault();
                    menu?.insert(person);
                  }}
                  className="relative flex min-h-8 cursor-default items-center rounded-md px-2 text-sm aria-selected:bg-accent aria-selected:text-accent-foreground aria-selected:before:absolute aria-selected:before:inset-y-1 aria-selected:before:left-0 aria-selected:before:w-0.5 aria-selected:before:rounded-full aria-selected:before:bg-ring max-md:min-h-11"
                >
                  {person.display_name}
                </div>
              ))}
            </div>
          ) : (
            <p id={listId} className="px-2 py-1.5 text-sm text-muted-foreground">
              No one matches.
            </p>
          )}
        </PopoverContent>
      </Popover>
      {cite && <CitePopover at={cite} citing={citing.menu} listId={`${id}-cite`} />}
      <div role="status" className="sr-only">
        {menu &&
          people &&
          (shown.length === 1 ? "1 person matches." : `${shown.length} people match.`)}
      </div>
    </>
  );
}
