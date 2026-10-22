import { appContracts } from "./apps.ts";
import { assignmentContracts } from "./assignments.ts";
import { assistantContracts } from "./assistant.ts";
import { auditContracts } from "./audit.ts";
import { caseContracts } from "./cases.ts";
import { chatContracts } from "./chat.ts";
import { checkContracts } from "./checks.ts";
import { collaborationContracts } from "./collaboration.ts";
import { commandContracts } from "./commands.ts";
import { contextContracts } from "./context.ts";
import { dataContracts } from "./data.ts";
import { documentContracts } from "./documents.ts";
import { draftContracts } from "./drafts.ts";
import { evidenceContracts } from "./evidence.ts";
import { exportContracts } from "./exports.ts";
import { formContracts } from "./forms.ts";
import { holdContracts } from "./holds.ts";
import { importContracts } from "./imports.ts";
import { inboxContracts } from "./inbox.ts";
import { insightContracts } from "./insights.ts";
import { meetingContracts } from "./meetings.ts";
import { metaContracts } from "./meta.ts";
import { oauthContracts } from "./oauth.ts";
import { organizationContracts } from "./organization.ts";
import { pageContracts } from "./pages.ts";
import { permissionContracts } from "./permissions.ts";
import { policyContracts } from "./policies.ts";
import { processContracts } from "./processes.ts";
import { syncContracts } from "./sync.ts";
import { unsentContracts } from "./unsent.ts";
import { webhookContracts } from "./webhooks.ts";

export * from "./apps.ts";
export * from "./assignments.ts";
export * from "./assistant.ts";
export * from "./audit.ts";
export * from "./cases.ts";
export * from "./chat.ts";
export * from "./checks.ts";
export * from "./collaboration.ts";
export * from "./commands.ts";
export * from "./context.ts";
export * from "./data.ts";
export * from "./documents.ts";
export * from "./drafts.ts";
export * from "./evidence.ts";
export * from "./exports.ts";
export * from "./forms.ts";
export * from "./holds.ts";
export * from "./imports.ts";
export * from "./inbox.ts";
export * from "./insights.ts";
export * from "./meetings.ts";
export * from "./meta.ts";
export * from "./oauth.ts";
export * from "./organization.ts";
export * from "./pages.ts";
export * from "./permissions.ts";
export * from "./policies.ts";
export * from "./processes.ts";
export * from "./sync.ts";
export * from "./unsent.ts";
export * from "./webhooks.ts";

/**
 * Every Phase 1 operation's public contract, in registry order: the single source the service
 * implements and the OpenAPI document, the MCP tools, and the client types are emitted from.
 */
export const contracts = [
  ...organizationContracts,
  ...metaContracts,
  ...dataContracts,
  ...importContracts,
  ...processContracts,
  ...commandContracts,
  ...caseContracts,
  ...evidenceContracts,
  ...assignmentContracts,
  ...formContracts,
  ...policyContracts,
  ...documentContracts,
  ...collaborationContracts,
  ...inboxContracts,
  ...unsentContracts,
  ...auditContracts,
  ...exportContracts,
  ...checkContracts,
  ...syncContracts,
  ...chatContracts,
  ...oauthContracts,
  ...appContracts,
  ...webhookContracts,
  ...draftContracts,
  ...permissionContracts,
  ...pageContracts,
  ...meetingContracts,
  ...contextContracts,
  ...assistantContracts,
  ...insightContracts,
  ...holdContracts,
] as const;
