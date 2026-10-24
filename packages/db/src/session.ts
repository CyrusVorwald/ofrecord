/**
 * The session settings the service sets per request or job (docs/tenancy-and-authorization.md,
 * Row-level security). Every policy keys on these, so the names and the coercion live here and
 * both the service and the schema suite apply them; a setting added here reaches both.
 */
export interface Session {
  actorId?: string;
  organizationId?: string;
  organizationSlug?: string;
  worker?: boolean;
  idpIssuer?: string;
  idpSubject?: string;
  magicLinkHash?: string;
  /**
   * Shows a request with no Actor the ready Audit packages with this package hash, and the case
   * numbers they name, for the public check of a package (docs/security.md, Verifying a package).
   */
  auditPackageHash?: string;
  /** Shows a request its own session row before an Actor is bound. */
  sessionTokenHash?: string;
  /** Shows a request the OAuth connection whose code or token has this hash, before an Actor is bound. */
  oauthSecretHash?: string;
  /** Shows a token request the Installation with this client id, before an Actor is bound. */
  installationClientId?: string;
  /** Shows a request the Installation token with this hash, before an Actor is bound. */
  installationTokenHash?: string;
  /**
   * Shows an Organization administrator holding `org.audit.read` the one Draft named here, set by
   * the audit read in the transaction that records the opening, whose statement is the first to
   * read it (ADR 0013, section 6; owner, 22 October).
   */
  draftAuditId?: string;
  /**
   * Show a request with no Actor and no Organization one chat account's live rows across
   * Organizations, and the live workspace of its tenant, to preview a link it pasted (wave 7,
   * CMP-7): the platform, the tenant, and the person, as the platform's verified request named them.
   */
  chatPlatform?: string;
  chatTenantId?: string;
  chatUserId?: string;
}

/** A bound session: an enabled Actor of the Organization. */
export type BoundSession = Required<Pick<Session, "actorId" | "organizationId">>;

export const settingNames: Record<keyof Session, string> = {
  actorId: "app.actor_id",
  organizationId: "app.organization_id",
  organizationSlug: "app.organization_slug",
  worker: "app.worker",
  idpIssuer: "app.idp_issuer",
  idpSubject: "app.idp_subject",
  magicLinkHash: "app.magic_link_hash",
  auditPackageHash: "app.audit_package_hash",
  sessionTokenHash: "app.session_token_hash",
  oauthSecretHash: "app.oauth_secret_hash",
  installationClientId: "app.installation_client_id",
  installationTokenHash: "app.installation_token_hash",
  draftAuditId: "app.draft_audit_id",
  chatPlatform: "app.chat_platform",
  chatTenantId: "app.chat_tenant_id",
  chatUserId: "app.chat_user_id",
};

/**
 * Every setting with the value to set, absent keys as '' to mimic a pooled connection after a
 * reset (policies read settings through NULLIF, so '' is unset).
 */
export function sessionSettings(session: Session): [name: string, value: string][] {
  return (Object.keys(settingNames) as (keyof Session)[]).map((key) => {
    const raw = session[key];
    const value = raw === undefined || raw === false ? "" : raw === true ? "on" : raw;
    return [settingNames[key], value];
  });
}
