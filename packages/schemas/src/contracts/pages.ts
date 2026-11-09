import { z } from "zod";
import { clientId, definitionRef, named, rowId, slug } from "../inputs.ts";
import {
  blockId,
  CitedByRow,
  PageDetail,
  PageDocument,
  PageRevision,
  PageRevisionRow,
  ReferenceTarget,
  SegmentMoment,
} from "../page.ts";
import { pageKinds, referenceTargetKinds } from "../page-text.ts";
import { countedPage, page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

/**
 * Pages, references, Cited by, and Freeze (ADR 0016, sections 2, 4, 5; docs/api-surface.md,
 * Workspace and meetings). A page is soft data: its saves need no Case lock and change nothing on
 * the record until it is frozen into a Version, which `add-evidence` then adds to a Requirement.
 */

const onCase = { project_id: rowId, case_id: rowId };
const onPage = { ...onCase, page_id: rowId };
const PAGES = "/projects/{project_id}/cases/{case_id}/pages";
const PAGE = `${PAGES}/{page_id}`;
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "That is not a SHA-256 hash.");

export const listPages = contract({
  name: "list-pages",
  group: "pages",
  kind: "read",
  tier: 1,
  method: "GET",
  path: PAGES,
  input: z.strictObject({ ...onCase, ...pageInput }),
  output: page(PageDetail.omit({ head: true, suggestions: true })),
  permissions: ["project.read"],
  description:
    "A case's pages, oldest first: each its kind, title, head revision, who holds the writer's place and until when, and the Version it was last frozen into.",
});

export const getPage = contract({
  name: "get-page",
  group: "pages",
  kind: "read",
  tier: 1,
  method: "GET",
  path: PAGE,
  input: z.strictObject(onPage),
  output: PageDetail,
  permissions: ["project.read"],
  description:
    "One page with its head revision in full: its content, who wrote which part, and its hash chain. A reference whose target the caller cannot read comes without its label and quote, marked unavailable. Its writer also reads the suggestions waiting for them.",
});

export const listPageRevisions = contract({
  name: "list-page-revisions",
  group: "pages",
  kind: "read",
  tier: 1,
  method: "GET",
  path: `${PAGE}/revisions`,
  input: z.strictObject({ ...onPage, ...pageInput }),
  output: page(PageRevisionRow),
  permissions: ["project.read"],
  description:
    "A page's revisions, newest first: who saved each and when, the revision it was based on or restored, the suggestion it was sent from, its hashes, and the Version it was frozen into.",
});

export const getPageRevision = contract({
  name: "get-page-revision",
  group: "pages",
  kind: "read",
  tier: 1,
  method: "GET",
  path: `${PAGE}/revisions/{revision_id}`,
  input: z.strictObject({ ...onPage, revision_id: rowId }),
  output: PageRevision,
  permissions: ["project.read"],
  description:
    "One revision of a page in full, with what it changed from the revision before, block by block and word by word.",
});

export const createPage = contract({
  name: "create-page",
  group: "pages",
  kind: "write",
  tier: 2,
  sensitive: ["text"],
  method: "POST",
  path: PAGES,
  status: 201,
  input: z.strictObject({
    ...onCase,
    id: clientId,
    kind: z.enum(pageKinds, { error: "Choose a kind of page." }),
    title: named("title"),
    content: PageDocument.optional(),
    /** The Outline of the Case's Process version it starts from (ADR 0016, section 7). */
    outline_id: definitionRef.optional(),
    /** The Meeting it records, for minutes (ADR 0018). */
    meeting_id: rowId.optional(),
  }),
  output: PageDetail,
  permissions: ["project.write"],
  confirmation: "Start the page {title}.",
  errors: ["project-archived"],
  description:
    "Starts a page on a case, as its first revision, and gives its writer's place to the caller. A page may start from an outline of the case's process version, and minutes may name their meeting. A client may name the page's id.",
});

export const savePageRevision = contract({
  name: "save-page-revision",
  group: "pages",
  kind: "write",
  tier: 2,
  sensitive: ["text"],
  method: "POST",
  path: `${PAGE}/revisions`,
  input: z.strictObject({
    ...onPage,
    /** The revision the content was edited from, which must be the head unless `merge` is set. */
    base_revision_id: rowId,
    content: PageDocument,
    title: named("title").optional(),
    /**
     * The content was edited from `base_revision_id`, an earlier revision; the server merges it onto
     * the head block by block, and refuses `page-merge-conflict` where both changed one block.
     */
    merge: z.literal(true).optional(),
  }),
  output: PageDetail,
  permissions: ["project.write"],
  confirmation: "Save the page.",
  errors: ["project-archived", "page-writer-held", "page-merge-conflict"],
  description:
    "Saves a page as a new revision from the head it was edited from; who wrote which part is worked out by the server from that base. The caller takes the writer's place when it is free or lapsed, and is refused while someone else holds it. A base that is not the head answers 409; read the page again. With `merge`, a change edited from an earlier revision is merged onto the head block by block instead, and refused `page-merge-conflict` where both changed one block. References are written with the revision.",
});

export const takePageWriter = contract({
  name: "take-page-writer",
  group: "pages",
  kind: "write",
  tier: 1,
  method: "POST",
  path: `${PAGE}/writer`,
  input: z.strictObject(onPage),
  output: PageDetail,
  permissions: ["project.write"],
  idempotent: true,
  errors: ["project-archived", "page-writer-held"],
  description:
    "Takes the page's one writer's place for ten minutes, or keeps it for the writer who holds it. Refused while someone else holds it; anyone else suggests.",
});

export const restorePageRevision = contract({
  name: "restore-page-revision",
  group: "pages",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  method: "POST",
  path: `${PAGE}/revisions/{revision_id}/restore`,
  input: z.strictObject({ ...onPage, revision_id: rowId, base_revision_id: rowId }),
  output: PageDetail,
  permissions: ["project.write"],
  confirmation: "Restore the page as it was.",
  errors: ["project-archived", "page-writer-held"],
  description:
    "Brings back an earlier revision's content as a new revision; nothing is removed from the history.",
});

export const suggestPageEdit = contract({
  name: "suggest-page-edit",
  group: "pages",
  kind: "write",
  tier: 2,
  method: "POST",
  path: `${PAGE}/suggestions`,
  input: z.strictObject({ ...onPage, base_revision_id: rowId, content: PageDocument }),
  output: z.object({ draft_id: z.string(), writer_actor_id: z.string() }),
  permissions: ["project.write"],
  confirmation: "Suggest this change to the page's writer.",
  errors: ["project-archived", "page-no-writer"],
  description:
    "Suggests a change to a page someone else is writing: a Draft for its writer, who sends or discards it. Sent, it becomes a revision, its text credited to the suggester.",
});

export const freezePage = contract({
  name: "freeze-page",
  group: "pages",
  kind: "write",
  tier: 2,
  sensitive: ["irreversible"],
  method: "POST",
  path: `${PAGE}/freeze`,
  input: z.strictObject({
    ...onPage,
    /** The revision the page showed, which must be the head. */
    revision_id: rowId,
    /** SHA-256 of that revision's text as the page rendered it. */
    text_hash: sha256,
    /** The document type of the page's Document; the page kind's when absent. */
    document_type_slug: slug.optional(),
  }),
  output: z.object({
    page: PageDetail,
    document_id: z.string(),
    document_version_id: z.string(),
    version_number: z.int(),
  }),
  permissions: ["project.write"],
  confirmation: "Freeze the page as a version.",
  errors: ["project-archived", "page-writer-held", "references-unresolved"],
  description:
    "Freezes a page's head revision into a Version of the page's Document, once every reference resolves and every quote equals what it cites; a refusal names each that does not. The Version names the revision chain by its hash. Add it to a step with add-evidence.",
});

export const listCitedBy = contract({
  name: "list-cited-by",
  group: "pages",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/cited-by",
  input: z.strictObject({
    target_kind: z.enum(referenceTargetKinds),
    target_id: rowId,
    ...pageInput,
  }),
  output: countedPage(CitedByRow),
  permissions: [],
  description:
    "Everything that cites a Policy version, an Evidence version, a Decision, a step, or a block of a frozen page, newest first, each with the sentence that cites it; counted over what the caller may read.",
});

export const listReferenceTargets = contract({
  name: "list-reference-targets",
  group: "pages",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/reference-targets",
  input: z.strictObject({
    ...onCase,
    q: z.string().max(200).optional(),
    kind: z.enum(referenceTargetKinds).optional(),
  }),
  output: z.object({ items: z.array(ReferenceTarget) }),
  permissions: ["project.read"],
  description:
    "What a writer on a case may cite, among what they may read: the Policy versions its process cites and the project's, the case's Evidence versions, Decisions, and steps, and the blocks of its frozen pages, matching the words given.",
});

export const getReferenceTarget = contract({
  name: "get-reference-target",
  group: "pages",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/reference-targets/{target_kind}/{target_id}",
  input: z.strictObject({
    ...onCase,
    target_kind: z.enum(referenceTargetKinds),
    target_id: rowId,
  }),
  output: ReferenceTarget.extend({
    /** The text a quote is chosen from; null when it has none to quote. */
    text: z.string().nullable(),
    /** A transcript segment's meeting, moment in milliseconds, and speaker as heard; else null. */
    moment: SegmentMoment.nullable(),
  }),
  permissions: ["project.read"],
  description:
    "One thing a writer may cite, with its text to choose a quote from: a Policy version's text, or an Evidence version's extracted text.",
});

export const findUnlinkedMentions = contract({
  name: "find-unlinked-mentions",
  group: "pages",
  kind: "read",
  tier: 1,
  method: "POST",
  path: "/projects/{project_id}/cases/{case_id}/unlinked-mentions",
  input: z.strictObject({
    ...onCase,
    /** The text to look in, block by block, each with the spans already linked. */
    blocks: z
      .array(
        z.strictObject({
          id: blockId,
          text: z.string().max(20_000),
          linked: z.array(z.strictObject({ start: z.int().min(0), end: z.int().min(0) })).max(500),
        }),
      )
      .max(500),
  }),
  output: z.object({
    items: z.array(
      z.object({
        block_id: z.string(),
        start: z.int(),
        end: z.int(),
        /** The words as they stand in the text. */
        text: z.string(),
        target: ReferenceTarget,
      }),
    ),
  }),
  permissions: ["project.read"],
  description:
    "The names in a text that could be linked and are not: Policy names, the case's Evidence, Parties, and case numbers the caller may read, each matched whole and exactly but for case, as Obsidian's unlinked mentions are; no model, and nothing is linked until the writer chooses it.",
});

export const pageContracts = [
  listPages,
  getPage,
  listPageRevisions,
  getPageRevision,
  createPage,
  savePageRevision,
  takePageWriter,
  restorePageRevision,
  suggestPageEdit,
  freezePage,
  listCitedBy,
  listReferenceTargets,
  getReferenceTarget,
  findUnlinkedMentions,
] as const;
