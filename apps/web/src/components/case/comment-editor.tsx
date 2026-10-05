import { commentMarkdown } from "@ofrecord/schemas/comment-markdown";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { commentClasses } from "@ofrecord/ui/classes/comment";
import { textareaClasses } from "@ofrecord/ui/classes/textarea";
import { cn } from "@ofrecord/ui/lib/utils";
import { Extension, getSchema } from "@tiptap/core";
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
import {
  defaultMarkdownSerializer,
  MarkdownParser,
  MarkdownSerializer,
  type MarkdownSerializerState,
} from "prosemirror-markdown";
import { type Ref, useEffect, useImperativeHandle, useRef } from "react";
import "./comment-editor.css";

const classes = (key: keyof typeof commentClasses) => ({
  HTMLAttributes: { class: commentClasses[key] },
});

/**
 * What a comment can hold, as the markdown configuration reads it (decision 1 in DECISIONS.md): no
 * headings, rules, images, or tables. A mention is a node from the start, with no menu yet, so a
 * mention posted through the API survives being pasted or sent again.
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
    isAllowedUri: (url) => /^(https?|mailto):/i.test(url),
    shouldAutoLink: (url) => /^https?:\/\//i.test(url),
  }),
  Mention.extend({ addProseMirrorPlugins: () => [] }).configure(classes("mention")),
];
const schema = getSchema(content);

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
    getAttrs: (token) => ({ id: (token.meta as { id: string }).id, label: token.content }),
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
  parserFor(into).parse(text) as Node;

export interface CommentEditorHandle {
  /** Replaces what is typed with markdown, as after a failed send. */
  setMarkdown(text: string): void;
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
  onChange: (markdown: string) => void;
  onSubmit: () => void;
  onEscape: () => void;
  ref?: Ref<CommentEditorHandle>;
}) {
  // The keys read the latest callbacks without rebuilding the editor.
  const latest = useRef({ onSubmit, onEscape });
  latest.current = { onSubmit, onEscape };
  const editor = useEditor({
    immediatelyRender: false,
    injectCSS: false,
    content: fromMarkdown(initial).toJSON(),
    extensions: [
      ...content,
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
            Escape: () => {
              latest.current.onEscape();
              return true;
            },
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
  });
  // Asked once the field is on the page, which EditorContent's own effect has done by now.
  const asked = useRef(false);
  useEffect(() => {
    if (!editor || asked.current) return;
    asked.current = true;
    if (autoFocus?.()) editor.commands.focus("end");
  }, [editor, autoFocus]);
  // Set on the field itself, since the editor reads its attributes once.
  useEffect(() => {
    const field = editor?.view.dom;
    if (!field) return;
    for (const [name, value] of [
      ["aria-describedby", describedBy],
      ["aria-invalid", invalid ? "true" : undefined],
    ] as const) {
      if (value) field.setAttribute(name, value);
      else field.removeAttribute(name);
    }
  }, [editor, describedBy, invalid]);
  useImperativeHandle(
    ref,
    () => ({
      setMarkdown: (text) =>
        editor?.commands.setContent(fromMarkdown(text, editor.schema).toJSON()),
    }),
    [editor],
  );
  return <EditorContent editor={editor} />;
}
