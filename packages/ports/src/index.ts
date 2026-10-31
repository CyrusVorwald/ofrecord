/** Ports the core depends on. Adapters implement them; a deployment profile selects adapters. See ADR 0006. */
import type { AuditFilingsPort } from "./audit-filings.ts";
import type { CalendarPort } from "./calendar.ts";
import type { ChatPorts } from "./chat.ts";
import type { Clock } from "./clock.ts";
import type { ContextSearchPort } from "./context-search.ts";
import type { ContextSourcePort } from "./context-source.ts";
import type { DocumentProcessingPort } from "./document-processing.ts";
import type { DocumentSourcePort } from "./document-source.ts";
import type { DomainRecordsPort } from "./domain-records.ts";
import type { EmailPort } from "./email.ts";
import type { IdentityPort } from "./identity.ts";
import type { KmsPort } from "./kms.ts";
import type { MeetingPlatformPort } from "./meeting-platform.ts";
import type { ModelPort } from "./model.ts";
import type { PdfRendererPort } from "./pdf-renderer.ts";
import type { StoragePort } from "./storage.ts";
import type { TenantConsentPort } from "./tenant-consent.ts";
import type { TextCompletionPort } from "./text-completion.ts";
import type { TimestampPort } from "./timestamps.ts";
import type { TranscriptionPort } from "./transcription.ts";

export { isReservedAddress, reservedRefusingLookup } from "./addresses.ts";
export * from "./audit-filings.ts";
export * from "./calendar.ts";
export type {
  ChatAccess,
  ChatAction,
  ChatAnswer,
  ChatBlock,
  ChatCard,
  ChatConversation,
  ChatInbound,
  ChatMessageRef,
  ChatOAuth,
  ChatPlatform,
  ChatPort,
  ChatPorts,
  ChatRequest,
  ChatTab,
  ChatUnfurl,
  ChatUser,
  ChatWorkspaceGrant,
} from "./chat.ts";
export type { Clock } from "./clock.ts";
export * from "./context-search.ts";
export * from "./context-source.ts";
export * from "./delegated.ts";
export {
  der,
  derChildren,
  fromPem,
  pem,
  readDer,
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
  SourceItem,
} from "./document-source.ts";
export {
  type DomainRecordsPort,
  domainVerificationRecord,
  systemDomainRecords,
} from "./domain-records.ts";
export {
  type DeliveryFailure,
  type DeliveryReport,
  deliveryFailures,
  type EmailAddress,
  type EmailPort,
  type OutboundEmail,
  type SendResult,
  simulatedFailure,
} from "./email.ts";
export {
  type IdentityErrorCode,
  isFinal,
  isPortError,
  ModelRefusal,
  PortError,
  type PortErrorCode,
  ProviderRefusal,
  refuseInput,
} from "./errors.ts";
export {
  type Answered,
  boundedFetch,
  cappedResponse,
  codeOfStatus,
  deadlineSignal,
  retryAfterMs,
  statusRefusal,
  vendorClient,
} from "./fetch.ts";
export type { HttpSurface } from "./http.ts";
export type { IdentityClaims, IdentityPort, SignInStart } from "./identity.ts";
export { isJsonObject, type JsonObject, jsonAt, textOf, vendorShape } from "./json.ts";
export type { KmsPort, SigningKey } from "./kms.ts";
export { mailSenderAuthenticated } from "./mail-authentication.ts";
export * from "./meeting-platform.ts";
export * from "./model.ts";
export { authorizationUrl, calendarRefusal, idTokenClaims, tokenGrant } from "./oauth.ts";
export { byCodeUnit } from "./order.ts";
export type { PdfRendererPort, PdfRenderOptions } from "./pdf-renderer.ts";
export type { ModelName } from "./records.ts";
export {
  checkCrl,
  checkOcspResponse,
  ocspRequest,
  type ValidationData,
} from "./revocation.ts";
export { isStorageKey, type SignedUpload, type StoragePort } from "./storage.ts";
export type { TenantConsentPort } from "./tenant-consent.ts";
export * from "./text-completion.ts";
export {
  readTimestampResponse,
  type Timestamp,
  type TimestampPort,
  TSA_OID,
  timestampRequest,
  tokenInfo,
} from "./timestamps.ts";
export { accessTokenOf, type HeldToken, heldToken } from "./tokens.ts";
export * from "./transcription.ts";
export { certificateParts, OID, readCertificate, selfSignedCertificate } from "./x509.ts";

export interface Ports {
  clock: Clock;
  identity: IdentityPort;
  email: EmailPort;
  storage: StoragePort;
  kms: KmsPort;
  /** Keyed by provider name, the value of `document_versions.source`. */
  documentSources: Record<string, DocumentSourcePort>;
  /**
   * Context connectors (ADR 0014, section 7), keyed by adapter, each naming its app (`source`);
   * empty when the profile lists none, and linking a pasted link then finds no app that recognizes it.
   */
  contextSources?: Record<string, ContextSourcePort>;
  /**
   * Federated search as the person (ADR 0014, section 7), by provider, such as `microsoft`; empty
   * when the deployment searches no app.
   */
  contextSearch?: Record<string, ContextSearchPort>;
  /** Text Renditions of a Version's bytes. */
  documentProcessing: DocumentProcessingPort;
  /** The Audit package PDF, rendered from its HTML in the worker (ADR 0004). */
  pdfRenderer: PdfRendererPort;
  /**
   * Typed decisions (A); absent when the profile selects `none` or the adapter could not start,
   * and Checks then say they are unavailable in this deployment.
   */
  model?: ModelPort;
  /**
   * Text completion (ADR 0009, section 2): the assistant and Enhanced notes; absent when the
   * profile selects `none`, and every feature on it then says it is unavailable in this deployment.
   */
  text?: TextCompletionPort;
  /** Single audits from a public registry; absent when the profile selects `none`. */
  auditFilings?: AuditFilingsPort;
  /** Trusted timestamps (RFC 3161, wave 5); absent when the profile names no authority. */
  timestamps?: TimestampPort;
  /**
   * Approval cards in Teams and Slack (ADR 0014), by platform; absent when the profile selects
   * none. A deployment may serve both, each Organization on its own.
   */
  chat?: ChatPorts;
  /**
   * Speech to text for a meeting's capture (ADR 0009, section 4; ADR 0018, section 3); absent when
   * the profile selects none, and capture then says it is unavailable in this deployment.
   */
  transcription?: TranscriptionPort;
  /**
   * Fetched and uploaded transcripts turned into segments, each segment naming the platform (the
   * `platform` adapter); every profile has it, since it calls nothing.
   */
  transcripts?: (platform: string) => TranscriptionPort;
  /**
   * Meeting platforms whose transcripts a Meeting may take after it ends (ADR 0018, section 2), by
   * platform; absent when the profile selects none, and linking a meeting then says so.
   */
  meetingPlatforms?: Partial<Record<string, MeetingPlatformPort>>;
  /** People's own calendars, read only (ADR 0018, section 9), by provider; absent when none is set up. */
  calendars?: Partial<Record<string, CalendarPort>>;
  /**
   * How an Organization claims its Microsoft tenant, by its administrator's consent (static review
   * SB-1); absent where the deployment serves one tenant of its own, or no Microsoft app.
   */
  microsoftTenant?: TenantConsentPort;
  /**
   * DNS TXT records, by which an Organization verifies a domain it lets people join by (owner,
   * 22 October); absent, a domain is verified only by an administrator's own address there.
   */
  domainRecords?: DomainRecordsPort;
}
