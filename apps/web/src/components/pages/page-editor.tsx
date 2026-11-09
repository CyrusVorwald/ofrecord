import type { PageDoc, ReferenceAttrs } from "@ofrecord/schemas";
import { isAllowedLink } from "@ofrecord/schemas/page-text";
import { useRouter } from "@tanstack/react-router";
import { type Editor, Extension, type Range } from "@tiptap/core";
import Bold from "@tiptap/extension-bold";
import Code from "@tiptap/extension-code";
import Document from "@tiptap/extension-document";
import HardBreak from "@tiptap/extension-hard-break";
import Heading from "@tiptap/extension-heading";
import Italic from "@tiptap/extension-italic";
import Link from "@tiptap/extension-link";
import { BulletList, ListItem, ListKeymap, OrderedList } from "@tiptap/extension-list";
import Paragraph from "@tiptap/extension-paragraph";
import Strike from "@tiptap/extension-strike";
import { TableKit } from "@tiptap/extension-table";
import Text from "@tiptap/extension-text";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { followsInPlace } from "@/lib/citations";
import { toPageDoc } from "@/lib/page-doc";
import type { ReferenceTarget } from "@/lib/pages";
import { BlockIds, FlaggedReferences, flaggedKey, Reference } from "./page-extensions";
import { CitePopover, QuoteDialog, referenceTo, useCiting } from "./reference-picker";
import { indexText, textblocks } from "./text-index";
import type { MentionSource } from "./unlinked-mentions";

/** The block the cursor is in, by its id, and whether it is a heading; null outside one. */
export interface CursorBlock {
  id: string;
  heading: boolean;
}

import "./page-editor.css";

interface OnCase {
  project_id: string;
  case_id: string;
}

/** What a parent asks of the editor: its content now, a new one, and marks on refused references. */
export interface PageEditorHandle extends MentionSource {
  doc(): PageDoc | null;
  setDoc(doc: PageDoc): void;
  flag(referenceIds: readonly string[]): void;
  cursorBlock(): CursorBlock | null;
}

/** The textblock the selection starts in, when it carries an id. */
function blockAtCursor(editor: Editor): CursorBlock | null {
  const parent = editor.state.selection.$from.parent;
  const id = parent.attrs.id;
  return typeof id === "string" ? { id, heading: parent.type.name === "heading" } : null;
}

/** Each block of the page with an id, indexed for finding names in it. */
const indexedBlocks = (editor: Editor) =>
  textblocks(editor.state.doc).flatMap(({ node, start }) =>
    typeof node.attrs.id === "string"
      ? [{ id: node.attrs.id, index: indexText([{ node, start }]) }]
      : [],
  );

/** Replaces a mention's words with a reference to what it names, if they still stand there. */
function linkIn(editor: Editor, m: Parameters<MentionSource["linkMention"]>[0]): boolean {
  const block = indexedBlocks(editor).find((b) => b.id === m.block_id);
  const from = block?.index.posAt(m.start);
  const to = block?.index.posAt(m.end);
  if (from == null || to == null || editor.state.doc.textBetween(from, to) !== m.text) return false;
  return editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, { type: "reference", attrs: referenceTo(m.target) })
    .run();
}

/** What a page holds (packages/schemas/src/page.ts), each an editor extension. */
const content = [
  Document,
  Paragraph,
  Text,
  Heading.configure({ levels: [1, 2, 3] }),
  Bold,
  Italic,
  Strike,
  Code,
  Link.configure({ openOnClick: false, defaultProtocol: "https", isAllowedUri: isAllowedLink }),
  BulletList,
  OrderedList,
  ListItem,
  ListKeymap,
  HardBreak,
  TableKit.configure({ table: { resizable: false } }),
  // A table of three columns under a header row, as Linear's documents add one from the keyboard.
  Extension.create({
    name: "pageKeys",
    addKeyboardShortcuts() {
      return {
        "Mod-Alt-t": () =>
          this.editor.commands.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
      };
    },
  }),
  BlockIds,
  Reference,
  FlaggedReferences,
  UndoRedo,
];

/**
 * A page's editor (docs/client/pages.md, Pages and references): TipTap with headings, lists,
 * tables, and block ids, as Linear's documents are, and "[[" or "@" to cite what the writer may
 * read, choosing a quote from the text it cites. It edits freely; the page around it decides
 * whether an edit saves or is suggested.
 */
export function PageEditor({
  at,
  initial,
  label,
  editable,
  onChange,
  onBlur,
  onDocSet,
  ref,
}: {
  at: OnCase;
  initial: PageDoc;
  label: string;
  editable: boolean;
  onChange: (doc: PageDoc) => void;
  onBlur?: () => void;
  /** Hears the text set without an edit: as the editor is made, and by `setDoc`, which emits no update. */
  onDocSet?: () => void;
  ref?: Ref<PageEditorHandle>;
}) {
  const [quoting, setQuoting] = useState<{ target: ReferenceTarget; range: Range } | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const router = useRouter();
  const insert = (attrs: ReferenceAttrs, range: Range) =>
    editorRef.current
      ?.chain()
      .focus()
      .insertContentAt(range, [
        { type: "reference", attrs },
        { type: "text", text: " " },
      ])
      .run();
  const citing = useCiting("page-cite-list", (target, range) => {
    if (target.quotable) setQuoting({ target, range });
    else insert(referenceTo(target), range);
  });
  const editor = useEditor({
    immediatelyRender: false,
    injectCSS: false,
    editable,
    content: initial,
    extensions: [
      ...content,
      Placeholder.configure({
        placeholder: "Write here. Type [[ to cite a policy, evidence, or a decision.",
      }),
      citing.trigger("[["),
      citing.trigger("@"),
    ],
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        "aria-autocomplete": "list",
        ...citing.menu.attributes,
        class: "page-editor flex min-h-64 flex-col gap-3 text-sm leading-6 outline-none",
      },
      handleDOMEvents: {
        // A plain click on a reference opens what it cites, as a click on a Linear mention does.
        click: (_view, event) => {
          const link = (event.target as Element | null)?.closest?.("a");
          const href = link?.hasAttribute("data-reference") ? link.getAttribute("href") : null;
          if (!href || !followsInPlace(event)) return false;
          event.preventDefault();
          void router.navigate({ href });
          return true;
        },
      },
    },
    onUpdate: ({ editor: e }) => onChange(toPageDoc(e.getJSON())),
    onBlur: () => onBlur?.(),
  });
  // Read by the cite menu's callbacks, never while rendering (React's rule for refs).
  const docSet = useRef(onDocSet);
  useLayoutEffect(() => {
    editorRef.current = editor;
    docSet.current = onDocSet;
  });
  useEffect(() => {
    if (editor) docSet.current?.();
  }, [editor]);
  // No update for the change of mode: the text is as it was, and an update would save it again.
  useEffect(() => {
    editor?.setEditable(editable, false);
  }, [editor, editable]);
  useImperativeHandle(
    ref,
    () => ({
      doc: () => (editor ? toPageDoc(editor.getJSON()) : null),
      setDoc: (doc) => {
        editor?.commands.setContent(doc, { emitUpdate: false });
        docSet.current?.();
      },
      flag: (ids) => editor?.view.dispatch(editor.state.tr.setMeta(flaggedKey, ids)),
      cursorBlock: () => (editor ? blockAtCursor(editor) : null),
      mentionBlocks: () =>
        editor
          ? indexedBlocks(editor).map((b) => ({
              id: b.id,
              text: b.index.text,
              linked: b.index.linked,
            }))
          : [],
      linkMention: (m) => (editor ? linkIn(editor, m) : false),
    }),
    [editor],
  );
  return (
    <>
      <EditorContent editor={editor} />
      <CitePopover at={at} citing={citing} />
      <QuoteDialog
        at={at}
        target={quoting?.target ?? null}
        onClose={() => setQuoting(null)}
        onCite={(attrs) => {
          if (quoting) insert(attrs, quoting.range);
          setQuoting(null);
        }}
      />
    </>
  );
}
