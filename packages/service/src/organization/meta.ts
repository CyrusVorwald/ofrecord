import {
  apiVersions,
  contracts as everyContract,
  newestApiVersion,
  type OperationDefinition,
  oldestApiVersion,
  sinceOf,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/meta";
import { implement, type ServiceDeps } from "../registry/definition.ts";

/** What the deployment's answer is made from: its build, its ports, and its profile's defaults. */
type Deployment = Pick<ServiceDeps, "ports" | "defaults"> & { release: string };

/**
 * What this deployment serves (ADR 0019, section 7), the same to anyone, signed in or not
 * (docs/security.md, What is answered without sign-in): the build, which `OfRecord-Release` names
 * on every response; the API versions, which a refused version names; the operations, which the
 * OpenAPI document lists; and what the deployment's profile makes available. Nothing in it is an
 * Organization's. The operations are the contracts, which the registry implements one for one
 * (registry-coverage.test.ts). Inbound mail, webhooks, and MCP are not built yet, so this deployment
 * offers none of them.
 */
export const deploymentMeta = ({ release, ports, defaults }: Deployment) => ({
  release,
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
    model_decisions: ports.model.answer !== undefined,
    inbound_mail: false,
    webhooks: false,
    mcp: false,
    mcp_tier4_enabled: defaults.mcp_tier4_enabled,
    chat_teams: ports.chat?.platform === "teams",
  },
  toolsets: [],
});

/** `get-meta` for a signed-in caller: the same answer anyone gets. */
const getMeta = implement(contracts.getMeta, {
  scope: "organization",
  handler: async (ctx) => deploymentMeta(ctx),
});

export const metaOperations = [getMeta];
