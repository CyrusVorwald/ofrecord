import { z } from "zod";
import { LANDING_HREF } from "./citation-landing.ts";
import { Channel } from "./history.ts";
import { answeredInstant, rowId } from "./inputs.ts";
import {
  ALLOWED_LINK,
  BLOCK_ID,
  type ListItemNode,
  type ListNode,
  pageKinds,
  referenceSourceKinds,
  referenceTargetKinds,
  spanAuthors,
} from "./page-text.ts";

/**
 * A page's content as the API takes and answers it (ADR 0016, section 4): TipTap's ProseMirror
 * document, every object strict, so a node or attribute OfRecord does not know is refused rather
 * than dropped. A block's `id` may be left out and the server gives it one. The pure functions over
 * it live in page-text.ts, which the browser imports without zod.
 */

const MAX_TEXT = 20_000;
const MAX_BLOCKS = 2_000;

/** A block's id, wherever a contract names one. */
export const blockId = z
  .string()
  .regex(
    new RegExp(`^${BLOCK_ID}$`),
    "A block's id is 1 to 64 letters, digits, dashes, or underscores.",
  );
/** A node's id, which the server mints when a client leaves it out (`withBlockIds`). */
const nodeId = blockId.exactOptional();
const offset = z.int().min(0).max(10_000_000);

const Mark = z.union([
  z.strictObject({ type: z.enum(["bold", "italic", "strike", "code"]) }),
  z.strictObject({
    type: z.literal("link"),
    attrs: z.strictObject({
      href: z
        .string()
        .max(2_000)
        .regex(ALLOWED_LINK, "A link goes to an http, https, or mailto address."),
    }),
  }),
]);

const ReferenceAttributes = z
  .strictObject({
    id: rowId,
    target_kind: z.enum(referenceTargetKinds),
    target_id: rowId,
    target_version: z.int().min(1).nullable(),
    target_block_id: blockId.nullable(),
    target_start: offset.nullable(),
    target_end: offset.nullable(),
    quote: z.string().min(1).max(5_000).nullable(),
    label: z.string().min(1).max(300),
    unavailable: z.boolean().exactOptional(),
    /** Where it opens, as the server last resolved it for its reader (`landingHref`). */
    href: z.string().max(500).regex(LANDING_HREF).exactOptional(),
  })
  .meta({ id: "ReferenceAttrs" });

const Inline = z.union([
  z.strictObject({
    type: z.literal("text"),
    text: z.string().min(1).max(MAX_TEXT),
    marks: z.array(Mark).max(5).exactOptional(),
  }),
  z.strictObject({ type: z.literal("hardBreak") }),
  z.strictObject({ type: z.literal("reference"), attrs: ReferenceAttributes }),
]);
const inlines = z.array(Inline).max(5_000).exactOptional();

const Paragraph = z.strictObject({
  type: z.literal("paragraph"),
  attrs: z.strictObject({ id: nodeId }),
  content: inlines,
});
const Heading = z.strictObject({
  type: z.literal("heading"),
  attrs: z.strictObject({
    id: nodeId,
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  }),
  content: inlines,
});

// A list item holds paragraphs and lists, which hold list items: one recursive pair. zod infers no
// type through z.lazy, so each is annotated with its plain type, which its shape must meet. Optional
// fields are exact (absent, never undefined), so the parsed tree is PageDoc itself.
const ListItem: z.ZodType<ListItemNode, ListItemNode> = z
  .lazy(() =>
    z.strictObject({
      type: z.literal("listItem"),
      attrs: z.strictObject({ id: nodeId }),
      content: z
        .array(z.union([Paragraph, List]))
        .min(1)
        .max(MAX_BLOCKS),
    }),
  )
  .meta({ id: "PageListItem" });
const List: z.ZodType<ListNode, ListNode> = z
  .lazy(() =>
    z.union([
      z.strictObject({
        type: z.literal("bulletList"),
        attrs: z.strictObject({ id: nodeId }),
        content: z.array(ListItem).min(1).max(MAX_BLOCKS),
      }),
      z.strictObject({
        type: z.literal("orderedList"),
        attrs: z.strictObject({ id: nodeId, start: z.int().min(0).max(1_000_000).exactOptional() }),
        content: z.array(ListItem).min(1).max(MAX_BLOCKS),
      }),
    ]),
  )
  .meta({ id: "PageList" });

const Cell = z.strictObject({
  type: z.enum(["tableCell", "tableHeader"]),
  attrs: z.strictObject({
    id: nodeId,
    colspan: z.int().min(1).max(100).exactOptional(),
    rowspan: z.int().min(1).max(100).exactOptional(),
  }),
  content: z.array(Paragraph).min(1).max(100),
});
const Table = z.strictObject({
  type: z.literal("table"),
  attrs: z.strictObject({ id: nodeId }),
  content: z
    .array(
      z.strictObject({
        type: z.literal("tableRow"),
        attrs: z.strictObject({ id: nodeId }),
        content: z.array(Cell).min(1).max(100),
      }),
    )
    .min(1)
    .max(1_000),
});

/** A page's document: its blocks, in order. */
export const PageDocument = z
  .strictObject({
    type: z.literal("doc"),
    content: z.array(z.union([Paragraph, Heading, List, Table])).max(MAX_BLOCKS),
  })
  .meta({ id: "PageDocument" });

/** Who wrote a span of a block's text, stored with the revision and never worked out later. */
export const AuthorSpan = z
  .object({
    block_id: z.string(),
    start: z.int(),
    end: z.int(),
    by: z.enum(spanAuthors),
    actor_id: z.string(),
  })
  .meta({ id: "AuthorSpan" });
export type AuthorSpan = z.infer<typeof AuthorSpan>;

/** A page as a list shows it: its head and its writer's place. */
export const PageRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    case_id: z.string(),
    kind: z.enum(pageKinds),
    title: z.string(),
    archived_at: answeredInstant.nullable(),
    outline_id: z.string().nullable(),
    head_revision_id: z.string().nullable(),
    head_number: z.int().nullable(),
    /** The one writer and until when their place holds; null when nobody holds it now. */
    writer_actor_id: z.string().nullable(),
    writer_until: answeredInstant.nullable(),
    ready_to_freeze_at: answeredInstant.nullable(),
    document_id: z.string().nullable(),
    /** The newest frozen Version, its number, and the revision it froze; null before any Freeze. */
    frozen_version_id: z.string().nullable(),
    frozen_version_number: z.int().nullable(),
    frozen_revision_id: z.string().nullable(),
    created_at: answeredInstant,
    updated_at: answeredInstant,
    created_by_actor_id: z.string(),
  })
  .meta({ id: "PageRow" });
export type PageRow = z.infer<typeof PageRow>;

/** A revision as the history lists it. */
export const PageRevisionRow = z
  .object({
    id: z.string(),
    page_id: z.string(),
    number: z.int(),
    base_revision_id: z.string().nullable(),
    restored_from_revision_id: z.string().nullable(),
    restored_from_number: z.int().nullable(),
    text_hash: z.string(),
    previous_hash: z.string(),
    hash: z.string(),
    /** The suggestion it was sent from; its spans credit the suggester. */
    draft_id: z.string().nullable(),
    /** The Version this revision was frozen into, by its number; null when it was not. */
    frozen_version_number: z.int().nullable(),
    channel: Channel,
    created_at: answeredInstant,
    created_by_actor_id: z.string(),
  })
  .meta({ id: "PageRevisionRow" });
export type PageRevisionRow = z.infer<typeof PageRevisionRow>;

const DiffSegment = z.object({ op: z.enum(["equal", "insert", "delete"]), text: z.string() });
/** What one revision changed from another, block by block, each with its word diff. */
const BlockChanges = z.array(
  z.object({
    block_id: z.string(),
    change: z.enum(["added", "removed", "changed"]),
    segments: z.array(DiffSegment),
  }),
);

/** One revision in full: its content as the reader may read it, its spans, and what it changed. */
export const PageRevision = PageRevisionRow.extend({
  content: PageDocument,
  spans: z.array(AuthorSpan),
  changes: BlockChanges,
}).meta({ id: "PageRevision" });
export type PageRevision = z.infer<typeof PageRevision>;

/** A page with its head revision in full and its open suggestions to the reader, if they write it. */
export const PageDetail = PageRow.extend({
  head: PageRevision.nullable(),
  /** The Drafts suggested to this page that the reader, as its writer, may send or discard. */
  suggestions: z.array(
    z.object({
      draft_id: z.string(),
      suggested_by_actor_id: z.string(),
      base_revision_id: z.string(),
      created_at: answeredInstant,
      content: PageDocument,
      changes: BlockChanges,
    }),
  ),
}).meta({ id: "PageDetail" });
export type PageDetail = z.infer<typeof PageDetail>;

/** One citation of a target, as Cited by lists it, with the sentence that cites. */
export const CitedByRow = z
  .object({
    reference_id: z.string(),
    source_kind: z.enum(referenceSourceKinds),
    source_id: z.string(),
    project_id: z.string().nullable(),
    case_id: z.string().nullable(),
    record_id: z.string().nullable(),
    /** The page, its title, and the Case's number, for a page's citation. */
    page_id: z.string().nullable(),
    page_title: z.string().nullable(),
    case_number: z.int().nullable(),
    /** The Comment, for a Comment's. */
    comment_id: z.string().nullable(),
    target_version: z.int().nullable(),
    target_start: z.int().nullable(),
    target_end: z.int().nullable(),
    /** The sentence that cites it, as the reader reads it now. */
    sentence: z.string(),
    created_at: answeredInstant,
    created_by_actor_id: z.string(),
  })
  .meta({ id: "CitedByRow" });
export type CitedByRow = z.infer<typeof CitedByRow>;

/** A transcript segment's meeting, its moment in milliseconds, and its speaker as heard. */
export const SegmentMoment = z
  .object({ meeting_id: z.string(), starts_ms: z.int(), speaker: z.string().nullable() })
  .meta({ id: "SegmentMoment" });

/** Something a writer may cite, as the picker offers it. */
export const ReferenceTarget = z
  .object({
    target_kind: z.enum(referenceTargetKinds),
    target_id: z.string(),
    target_version: z.int().nullable(),
    target_block_id: z.string().nullable(),
    /** Its name and version as a citation shows it: "Procurement policy, version 3". */
    label: z.string(),
    /** One line under the label: the case, the requirement, or the outcome. */
    detail: z.string().nullable(),
    /** Whether a passage can be quoted from it. */
    quotable: z.boolean(),
    /** Where it opens in the app, the same on every surface; null when it has no place. */
    href: z.string().nullable(),
  })
  .meta({ id: "ReferenceTarget" });
export type ReferenceTarget = z.infer<typeof ReferenceTarget>;
