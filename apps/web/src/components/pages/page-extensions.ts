import type { ReferenceAttrs } from "@ofrecord/schemas";
import { SOURCE_UNAVAILABLE } from "@ofrecord/schemas/page-text";
import { Extension, Node } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { referenceClasses } from "./reference-classes";

/**
 * The page editor's own extensions (ADR 0016, sections 2 and 4): an id on every block, which a
 * citation of a block and an author's span name; the inline reference, an atom that holds what it
 * cites by id and version and the quote chosen from it; and the marks a refused Freeze puts on the
 * references it names.
 */

/** The block types that carry an id, as the page's content names them. */
const BLOCK_TYPES = [
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
];

/** A new block's id: short, and unique enough within one page. */
const newBlockId = (): string => `b${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

/**
 * Gives every block an id: one split from another starts with none, and one pasted twice keeps its
 * id only the first time, so no two blocks share one.
 */
export const BlockIds = Extension.create({
  name: "blockIds",
  addGlobalAttributes() {
    return [
      {
        types: BLOCK_TYPES,
        attributes: {
          id: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => element.getAttribute("data-block-id"),
            renderHTML: (attributes) =>
              attributes.id ? { "data-block-id": attributes.id as string } : {},
          },
        },
      },
    ];
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("blockIds"),
        appendTransaction: (transactions, _before, state) => {
          if (!transactions.some((t) => t.docChanged)) return null;
          const seen = new Set<string>();
          const tr = state.tr;
          state.doc.descendants((node, pos) => {
            if (!BLOCK_TYPES.includes(node.type.name)) return true;
            const id = node.attrs.id as string | null;
            if (id && !seen.has(id)) seen.add(id);
            else {
              const fresh = newBlockId();
              seen.add(fresh);
              tr.setNodeMarkup(pos, undefined, { ...node.attrs, id: fresh });
            }
            return true;
          });
          return tr.docChanged ? tr.setMeta("addToHistory", false) : null;
        },
      }),
    ];
  },
});

const referenceKeys = [
  "id",
  "target_kind",
  "target_id",
  "target_version",
  "target_block_id",
  "target_start",
  "target_end",
  "quote",
  "label",
  "unavailable",
  "href",
] as const;

/** The words a reference shows: its target's name and version, or that the reader cannot read it. */
const referenceLabel = (attrs: Pick<ReferenceAttrs, "label" | "unavailable">) =>
  attrs.unavailable ? SOURCE_UNAVAILABLE : attrs.label;

/** What a reference says when pointed at: its quote, or what it cites. */
const referenceTitle = (attrs: ReferenceAttrs) =>
  attrs.unavailable
    ? "You cannot read what this cites."
    : attrs.quote
      ? `"${attrs.quote}"`
      : attrs.label;

/** The inline reference: an atom, so its label is never edited as text and its quote never typed. */
export const Reference = Node.create({
  name: "reference",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return Object.fromEntries(
      referenceKeys.map((key) => [key, { default: null, rendered: false }]),
    );
  },
  parseHTML() {
    return [
      {
        tag: "span[data-reference], a[data-reference]",
        getAttrs: (element) => {
          const stored = element.getAttribute("data-reference");
          if (stored === null) return false;
          try {
            return JSON.parse(stored) as ReferenceAttrs;
          } catch {
            return false;
          }
        },
      },
    ];
  },
  // A reference the reader can read is a link to where it opens, as Linear's mention keeps its
  // `href`; the editor follows a plain click on it in place (`followReference`).
  renderHTML({ node }) {
    const attrs = node.attrs as ReferenceAttrs;
    const href = attrs.unavailable ? null : (attrs.href ?? null);
    return [
      href ? "a" : "span",
      {
        "data-reference": JSON.stringify(attrs),
        "data-unavailable": attrs.unavailable ? "true" : "false",
        title: referenceTitle(attrs),
        class: referenceClasses,
        ...(href ? { href } : {}),
      },
      referenceLabel(attrs),
    ];
  },
  renderText: ({ node }) => referenceLabel(node.attrs as ReferenceAttrs),
});

const flaggedKey = new PluginKey<DecorationSet>("flaggedReferences");

/**
 * Marks the references a refused Freeze names, at their place in the text, until the next Freeze
 * or a change to them: `editor.view.dispatch(tr.setMeta(flaggedKey, ids))`.
 */
export const FlaggedReferences = Extension.create({
  name: "flaggedReferences",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: flaggedKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set, _before, state) {
            const ids = tr.getMeta(flaggedKey) as readonly string[] | undefined;
            if (ids === undefined) return set.map(tr.mapping, tr.doc);
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name === "reference" && ids.includes(node.attrs.id as string))
                decorations.push(
                  Decoration.node(pos, pos + node.nodeSize, { "data-flagged": "true" }),
                );
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
        props: { decorations: (state) => flaggedKey.getState(state) },
      }),
    ];
  },
});

export { flaggedKey };
