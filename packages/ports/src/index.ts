/** Ports the core depends on. Adapters implement them; a deployment profile selects adapters. See ADR 0006. */
import type { AuditFilingsPort } from "./audit-filings.ts";
import type { ChatPort } from "./chat.ts";
import type { Clock } from "./clock.ts";
import type { DocumentProcessingPort } from "./document-processing.ts";
import type { DocumentSourcePort } from "./document-source.ts";
import type { EmailPort } from "./email.ts";
import type { IdentityPort } from "./identity.ts";
import type { KmsPort } from "./kms.ts";
import type { ModelPort } from "./model.ts";
import type { PdfRendererPort } from "./pdf-renderer.ts";
import type { StoragePort } from "./storage.ts";
import type { TimestampPort } from "./timestamps.ts";

export * from "./audit-filings.ts";
export type {
  ChatAction,
  ChatBlock,
  ChatCard,
  ChatConversation,
  ChatInbound,
  ChatMessageRef,
  ChatPort,
  ChatRequest,
  ChatUser,
} from "./chat.ts";
export type { Clock } from "./clock.ts";
export {
  type DerElement,
  der,
  derBytes,
  derChildren,
  fromPem,
  pem,
  readDer,
  tlv,
} from "./der.ts";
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
export {
  type DeliveryFailure,
  type DeliveryReport,
  deliveryFailures,
  type EmailAddress,
  type EmailPort,
  type OutboundEmail,
  type SendResult,
  simulatedFailure,
  simulatedFailureDomains,
} from "./email.ts";
export { type IdentityErrorCode, isPortError, PortError } from "./errors.ts";
export { boundedFetch } from "./fetch.ts";
export type { HttpSurface } from "./http.ts";
export type { IdentityClaims, IdentityPort, SignInStart } from "./identity.ts";
export type { KmsPort, SigningKey } from "./kms.ts";
export * from "./model.ts";
export type { PdfRendererPort, PdfRenderOptions } from "./pdf-renderer.ts";
export { isStorageKey, type SignedUpload, type StoragePort } from "./storage.ts";
export {
  readTimestampResponse,
  type Timestamp,
  type TimestampPort,
  TSA_OID,
  timestampRequest,
  tokenInfo,
} from "./timestamps.ts";
export { certificateParts, OID, selfSignedCertificate } from "./x509.ts";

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
  /** Typed decisions (A); an empty object when the profile selects `none`. */
  model: ModelPort;
  /** Single audits from a public registry; absent when the profile selects `none`. */
  auditFilings?: AuditFilingsPort;
  /** Trusted timestamps (RFC 3161, wave 5); absent when the profile names no authority. */
  timestamps?: TimestampPort;
  /** Approval cards in Teams (ADR 0014); absent when the profile selects `none`. */
  chat?: ChatPort;
}
