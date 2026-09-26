/** Ports the core depends on. Adapters implement them; a deployment profile selects adapters. See ADR 0006. */
import type { Clock } from "./clock.ts";
import type { DocumentProcessingPort } from "./document-processing.ts";
import type { DocumentSourcePort } from "./document-source.ts";
import type { EmailPort } from "./email.ts";
import type { IdentityPort } from "./identity.ts";
import type { KmsPort } from "./kms.ts";
import type { ModelPort } from "./model.ts";
import type { PdfRendererPort } from "./pdf-renderer.ts";
import type { StoragePort } from "./storage.ts";

export type { Clock } from "./clock.ts";
export {
  cleanText,
  type DocumentProcessingPort,
  EXTRACTED_TEXT_MAX_CHARS,
  type ExtractedText,
  isTextType,
  mediaType,
} from "./document-processing.ts";
export type {
  DocumentSourcePort,
  SourceFetch,
  SourceItem,
  SourceListing,
} from "./document-source.ts";
export type { EmailAddress, EmailPort, OutboundEmail } from "./email.ts";
export {
  type DocumentProcessingErrorCode,
  type EmailErrorCode,
  type IdentityErrorCode,
  isPortError,
  type KmsErrorCode,
  type PdfRendererErrorCode,
  PortError,
  type PortErrorCode,
  type SourceErrorCode,
  type StorageErrorCode,
} from "./errors.ts";
export type { HttpSurface } from "./http.ts";
export type { IdentityClaims, IdentityPort, SignInStart } from "./identity.ts";
export type { KmsPort } from "./kms.ts";
export type { ModelPort } from "./model.ts";
export type { PdfRendererPort, PdfRenderOptions } from "./pdf-renderer.ts";
export {
  isStorageKey,
  type SignedUpload,
  type StoragePort,
  type StoredObject,
  storageKeyPattern,
} from "./storage.ts";

export interface Ports {
  clock: Clock;
  identity: IdentityPort;
  email: EmailPort;
  storage: StoragePort;
  kms: KmsPort;
  /** Keyed by provider name, the value of `document_versions.source`. */
  documentSources: Record<string, DocumentSourcePort>;
  /** Text Renditions of a Version's bytes. */
  documentProcessing: DocumentProcessingPort;
  /** The Audit package PDF, rendered from its HTML in the worker (ADR 0004). */
  pdfRenderer: PdfRendererPort;
  model?: ModelPort;
}
