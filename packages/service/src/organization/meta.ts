import {
  apiVersions,
  contracts as everyContract,
  newestApiVersion,
  type OperationDefinition,
  oldestApiVersion,
  sinceOf,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/meta";
import { implement } from "../registry/definition.ts";

/**
 * `get-meta` (ADR 0019, section 7): what this deployment serves, to any signed-in caller. The
 * operations are the contracts, which the registry implements one for one (registry-coverage.test.ts).
 * Inbound mail, webhooks, and MCP are not built yet, so this deployment offers none of them.
 */
const getMeta = implement(contracts.getMeta, {
  scope: "organization",
  handler: async (ctx) => ({
    release: ctx.release,
    api_versions: {
      served: apiVersions.map((v) => ({ version: v.version, breaking: v.breaking })),
      newest: newestApiVersion,
      oldest: oldestApiVersion,
    },
    operations: (everyContract as readonly OperationDefinition[]).map((op) => ({
      name: op.name,
      since: sinceOf(op),
      deprecation: op.deprecation ?? null,
    })),
    features: {
      model_decisions: ctx.ports.model.answer !== undefined,
      inbound_mail: false,
      webhooks: false,
      mcp: false,
      mcp_tier4_enabled: ctx.defaults.mcp_tier4_enabled,
      chat_teams: ctx.ports.chat?.platform === "teams",
    },
    toolsets: [],
  }),
});

export const metaOperations = [getMeta];
