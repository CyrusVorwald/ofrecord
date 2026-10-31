import { z } from "zod";
import { since } from "../api-versions.ts";
import {
  documentName,
  named,
  nullableProject,
  queryBoolean,
  rowId,
  slug,
  written,
} from "../inputs.ts";
import { uploadPurposes } from "../lists.ts";
import { page, pageInput, providerPageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

/** The document operations (docs/documents.md): document types, Documents, and their Versions. */
export const DocumentTypeRow = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    /** Whether an outside participant may send files of it, so their page lists it (wave 7, ET-10). */
    outside: since(z.boolean(), "2026-10-21"),
    archived_at: z.string().nullable(),
    created_at: z.string(),
  })
  .meta({ id: "DocumentTypeRow" });

export const DocumentRow = z
  .object({
    id: z.string(),
    project_id: z.string().nullable(),
    document_type_slug: z.string(),
    name: z.string(),
    current_version_id: z.string().nullable(),
    archived_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
    created_by_actor_id: z.string(),
  })
  .meta({ id: "DocumentRow" });

/** How far a Version has moved through processing (docs/documents.md, Processing). */
export const versionStatuses = ["received", "processed", "ready", "failed"] as const;

export const DocumentVersionRow = z
  .object({
    id: z.string(),
    document_id: z.string(),
    version_number: z.int(),
    file_id: z.string(),
    status: z.enum(versionStatuses),
    failure_reason: z.string().nullable(),
    source: z.string(),
    source_item_id: z.string().nullable(),
    source_version: z.string().nullable(),
    source_account: z.string().nullable(),
    /** When a poll found the item changed at its source; the Version is then stale where bound. */
    source_changed_at: z.string().nullable(),
    /** When the Version became ready; the current Version at an instant is the newest ready by then. */
    ready_at: z.string().nullable(),
    channel: z.string(),
    note: z.string().nullable(),
    created_at: z.string(),
    created_by_actor_id: z.string(),
  })
  .meta({ id: "DocumentVersionRow" });

/** A stored File as reads show it. */
export const FileInfo = z
  .object({
    id: z.string(),
    sha256: z.string(),
    size_bytes: z.number(),
    content_type: z.string(),
    original_name: z.string(),
  })
  .meta({ id: "FileInfo" });

/** A reserved upload: the File id it will have, and the signed link to send its bytes to. */
const UploadReserved = z.object({
  file_id: rowId,
  upload: z.object({
    url: z.string(),
    method: z.literal("PUT"),
    /** The headers to send with the bytes, exactly. */
    headers: z.record(z.string(), z.string()),
    expires_at: z.string(),
  }),
});

/**
 * The derived forms of a Version (docs/documents.md, Renditions), as the renditions table's own list
 * names them (packages/db); a service test holds the two lists equal.
 */
export const renditionKinds = [
  "text",
  "pdf",
  "thumbnail",
  "accessible",
  "embedding",
  "summary",
] as const;

export const RenditionInfo = z
  .object({
    id: z.string(),
    kind: z.enum(renditionKinds),
    created_at: z.string(),
  })
  .meta({ id: "RenditionInfo" });

/** A remark an uploader leaves on a Version, kept with it. */
const note = written(1000, "note").optional();

export const listDocumentTypes = contract({
  name: "list-document-types",
  group: "documents",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/document-types",
  input: z.strictObject(pageInput),
  output: page(DocumentTypeRow),
  permissions: [],
  description: "The document types of the organization.",
});

export const createDocumentType = contract({
  name: "create-document-type",
  group: "documents",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/document-types",
  input: z.strictObject({
    slug,
    name: named(),
    outside: since(
      z.boolean({ error: "Choose whether outside people send it." }).optional(),
      "2026-10-21",
    ),
  }),
  output: DocumentTypeRow,
  status: 201,
  permissions: ["org.definitions.manage"],
  // Document types are the organization's and name no project.
  archived: "allowed",
  confirmation: "Create the document type {name}.",
  description:
    "Creates a document type that steps can name; with `outside` true, one an outside participant is offered unasked, which a type is not by default.",
});

/**
 * Whether outside participants may send files of a document type unasked (wave 7, review B2; final
 * review ET-10): a new type is not offered to them until marked so; one a step asks them for is
 * theirs to send either way.
 */
export const updateDocumentType = contract({
  name: "update-document-type",
  group: "documents",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  idempotent: true,
  method: "PATCH",
  path: "/document-types/{slug}",
  input: z.strictObject({
    slug,
    outside: z.boolean({ error: "Choose whether outside people may send it." }),
  }),
  output: DocumentTypeRow,
  permissions: ["org.definitions.manage"],
  // Document types are the organization's and name no project.
  archived: "allowed",
  confirmation: "Change whether outside people may send {slug}.",
  description:
    "Sets whether outside participants may send files of a document type, so their emailed pages offer it.",
});

export const listDocuments = contract({
  name: "list-documents",
  group: "documents",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/documents",
  input: z.strictObject({
    project_id: nullableProject,
    document_type_slug: z.string().optional(),
    include_archived: queryBoolean,
    ...pageInput,
  }),
  output: page(DocumentRow),
  permissions: ["project.read"],
  description: "The documents the caller can see.",
});

export const getDocument = contract({
  name: "get-document",
  group: "documents",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/documents/{document_id}",
  input: z.strictObject({ document_id: rowId }),
  output: z.object({ document: DocumentRow, current_version: DocumentVersionRow.nullable() }),
  permissions: ["project.read"],
  description: "One document with its current version.",
});

export const createDocument = contract({
  name: "create-document",
  group: "documents",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/documents",
  input: z.strictObject({
    project_id: nullableProject,
    document_type_slug: z.string(),
    name: documentName,
  }),
  output: DocumentRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Create the document {name}.",
  errors: ["project-archived"],
  description: "Creates a document; its content arrives as versions.",
});

export const updateDocument = contract({
  name: "update-document",
  group: "documents",
  kind: "write",
  tier: 2,
  idempotent: true,
  method: "PATCH",
  path: "/documents/{document_id}",
  input: z.strictObject({ document_id: rowId, name: documentName }),
  output: DocumentRow,
  permissions: ["project.write"],
  confirmation: "Rename the document to {name}.",
  errors: ["project-archived"],
  description: "Renames a document.",
});

export const archiveDocument = contract({
  name: "archive-document",
  group: "documents",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  method: "POST",
  path: "/documents/{document_id}/archive",
  input: z.strictObject({ document_id: rowId }),
  output: DocumentRow,
  permissions: ["project.write"],
  confirmation:
    "Archive the document. It can no longer be added as evidence; existing evidence stays.",
  errors: ["project-archived"],
  destructive: true,
  description:
    "Archives a document: it can no longer be added as evidence, and nothing else changes.",
});

export const listDocumentVersions = contract({
  name: "list-document-versions",
  group: "documents",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/documents/{document_id}/versions",
  input: z.strictObject({ document_id: rowId, ...pageInput }),
  output: page(DocumentVersionRow),
  permissions: ["project.read"],
  description: "Every version of a document.",
});

export const getDocumentVersion = contract({
  name: "get-document-version",
  group: "documents",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/document-versions/{document_version_id}",
  input: z.strictObject({ document_version_id: rowId }),
  output: z.object({
    version: DocumentVersionRow,
    file: FileInfo,
    download_url: z.string(),
    /** When the signed link lapses; never later than the link's own expiry. */
    download_url_expires_at: z.string(),
  }),
  permissions: ["project.read"],
  description: "One document version with its file and a signed download link.",
});

export const createDocumentVersion = contract({
  name: "create-document-version",
  group: "documents",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/documents/{document_id}/versions",
  input: z.strictObject({
    document_id: rowId,
    content_type: z.string().min(1),
    size_bytes: z.int(),
  }),
  output: UploadReserved,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Add a new version to the document.",
  errors: ["document-archived", "project-archived"],
  description:
    "Starts a new version by upload: answers a signed upload link; confirm the upload to create the version. A file that is empty or too large is refused here, before anything is uploaded. An upload never confirmed is removed an hour after its link expires.",
});

export const createUpload = contract({
  name: "create-upload",
  group: "documents",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/uploads",
  input: z.strictObject({
    project_id: rowId,
    /** The file's type as the browser gives it; empty when it gives none. */
    content_type: z.string(),
    size_bytes: z.int(),
    /**
     * `intake` for a file dropped into a new case's form (wave 7): kept 24 hours after its
     * reservation and after each save of the form's kept draft that names it, not an hour.
     */
    purpose: since(z.enum(uploadPurposes).optional(), "2026-10-21"),
    /** The file's name as it came (wave 7), which a start binds it under when it names none. */
    original_name: since(z.string().min(1).optional(), "2026-10-21"),
  }),
  output: UploadReserved,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Upload a file.",
  errors: ["project-archived"],
  description:
    "Starts an upload for a file to add to a case: answers a signed upload link, before any document exists. Send the file_id with add-evidence, or with start-case's files, once the bytes are uploaded. A file that is empty or too large is refused here, before anything is uploaded. An upload never added is removed an hour after its link expires, or for purpose intake 24 hours after its form's draft was last kept.",
});

/**
 * Reads your own upload's bytes once they have arrived (wave 7): hashes them and extracts their
 * text, kept with the upload, so the checks a new case's form runs read the file and start-case
 * binds it without reading its bytes again. Answered as kept on a second call.
 */
export const readUpload = contract({
  name: "read-upload",
  group: "documents",
  kind: "write",
  tier: 1,
  method: "POST",
  path: "/projects/{project_id}/uploads/{file_id}/read",
  input: z.strictObject({ project_id: rowId, file_id: rowId }),
  output: z.object({
    file_id: rowId,
    size_bytes: z.number(),
    /** Whether the file has text a check can read; an image or an office file has none yet. */
    has_text: z.boolean(),
  }),
  permissions: ["project.write"],
  confirmation: "Read an uploaded file.",
  errors: ["upload-missing", "upload-confirmed", "project-archived"],
  since: "2026-10-21",
  description:
    "Reads your own upload once its bytes have arrived: records their hash and size and extracts their text, so the checks a new case's form runs can read it and start-case binds it without reading it again. A second call answers what was read.",
});

export const confirmDocumentVersion = contract({
  name: "confirm-document-version",
  group: "documents",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/documents/{document_id}/versions/confirm",
  input: z.strictObject({
    document_id: rowId,
    file_id: rowId,
    original_name: z.string().min(1),
    note,
  }),
  output: DocumentVersionRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Record the uploaded file as a new version of the document.",
  errors: ["upload-missing", "upload-confirmed", "document-archived", "project-archived"],
  description:
    "Confirms your own upload once: reads the stored bytes back, records their hash and size, and creates the version.",
});

export const listSourceItems = contract({
  name: "list-source-items",
  group: "documents",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/document-sources/{provider}/items",
  input: z.strictObject({
    provider: z.string(),
    parent_id: z.string().optional(),
    ...providerPageInput,
  }),
  output: page(
    z.object({
      id: z.string(),
      name: z.string(),
      kind: z.enum(["file", "folder"]),
      version: z.string().optional(),
      content_type: z.string().optional(),
      size_bytes: z.number().optional(),
      modified_at: z.string().optional(),
    }),
  ),
  permissions: [],
  errors: ["source-missing"],
  unavailable: true,
  description: "The items a member may see in a document source.",
});

export const importSourceItem = contract({
  name: "import-source-item",
  group: "documents",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/documents/{document_id}/versions/import",
  input: z.strictObject({
    document_id: rowId,
    provider: z.string(),
    item_id: z.string(),
    version: z.string(),
    note,
  }),
  output: DocumentVersionRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Import this exact version from {provider} as a new version of the document.",
  errors: ["source-changed", "source-missing", "document-archived", "project-archived"],
  unavailable: true,
  description: "Creates a version from one exact external version, recording where it came from.",
});

export const getRendition = contract({
  name: "get-rendition",
  group: "documents",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/document-versions/{document_version_id}/renditions/{kind}",
  input: z.strictObject({ document_version_id: rowId, kind: z.enum(renditionKinds) }),
  output: z.object({
    rendition: RenditionInfo,
    /** The text itself, for a text Rendition. */
    content: z.string().nullable(),
    /** A signed link valid five minutes, for a Rendition stored as a file. */
    download_url: z.string().nullable(),
    download_url_expires_at: z.string().nullable(),
  }),
  permissions: ["project.read"],
  description:
    "One derived form of a document version, such as its extracted text. Never authoritative; the version is.",
});

export const documentContracts = [
  listDocumentTypes,
  createDocumentType,
  updateDocumentType,
  listDocuments,
  getDocument,
  createDocument,
  updateDocument,
  archiveDocument,
  listDocumentVersions,
  getDocumentVersion,
  createDocumentVersion,
  createUpload,
  readUpload,
  confirmDocumentVersion,
  getRendition,
  listSourceItems,
  importSourceItem,
];
