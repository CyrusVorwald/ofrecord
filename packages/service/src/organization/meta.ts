import {
  apiVersions,
  contracts as everyContract,
  newestApiVersion,
  type OperationDefinition,
  oldestApiVersion,
  sinceOf,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/meta";
import { sql } from "drizzle-orm";
import { assistantSetting } from "../assistant/enabled.ts";
import { implement, type ServiceDeps } from "../registry/definition.ts";
import { one } from "../session/index.ts";

/** What the deployment's answer is made from: its build, its ports, and its profile's defaults. */
type Deployment = Pick<ServiceDeps, "ports" | "defaults"> & { release: string };

/**
 * What this deployment serves (ADR 0015, section 9), the same to anyone, signed in or not
 * (docs/security.md, What is answered without sign-in): the build, which `OfRecord-Release` names
 * on every response; the API versions, which a refused version names; the operations, which the
 * OpenAPI document lists; and what the deployment's profile makes available. Nothing in it is an
 * Organization's. The operations are the contracts, which the registry implements one for one
 * (registry-coverage.test.ts). Inbound mail is not built yet; webhooks are (ADR 0014, section 2),
 * to the destinations the profile allows. MCP is the profile's (docs/deployment-profiles.md, MCP per shape), and its toolsets are
 * the registry's groups, each with its operations (docs/api-surface.md, MCP).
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
    model_decisions: ports.model !== undefined,
    assistant: ports.text !== undefined,
    inbound_mail: false,
    webhooks: true,
    mcp: defaults.mcp_enabled,
    mcp_tier4_enabled: defaults.mcp_tier4_enabled,
    chat_teams: ports.chat?.teams?.inbound === true,
    chat_slack: ports.chat?.slack !== undefined,
    native_meetings: defaults.native_meetings,
    teams_app_url: ports.chat?.teams?.appUrl ?? null,
  },
  toolsets: toolsets(everyContract as readonly OperationDefinition[]),
});

/**
 * The toolsets `/mcp` serves, beside `whoami` at every address (docs/api-surface.md, MCP,
 * Addresses): a person's own work, as GitHub's bare address serves its default toolsets and
 * `/mcp/x/all` every one. Each group added here grows every default client's tool list, which
 * apps/api's MCP test holds to a measured size.
 */
export const DEFAULT_TOOLSETS: readonly string[] = ["cases", "assignments", "inbox"];

/** The MCP toolsets: one per registry group, in registry order, each naming its operations and whether `/mcp` serves it. */
function toolsets(ops: readonly Pick<OperationDefinition, "name" | "group">[]) {
  const groups = new Map<string, string[]>();
  for (const op of ops) groups.set(op.group, [...(groups.get(op.group) ?? []), op.name]);
  return [...groups].map(([name, operations]) => ({
    name,
    operations,
    default: DEFAULT_TOOLSETS.includes(name),
  }));
}

/**
 * `get-meta` for a signed-in caller: the answer anyone gets, but that MCP is on only once the
 * caller's Organization has allowed a client, since no client can sign in to it before then.
 */
const getMeta = implement(contracts.getMeta, {
  scope: "organization",
  handler: async (ctx) => {
    const meta = deploymentMeta(ctx);
    const allowed = await one(
      ctx.tx,
      sql`SELECT 1 FROM oauth_clients WHERE revoked_at IS NULL LIMIT 1`,
    );
    // The assistant is on for the caller only where their Organization has it on (wave 6).
    const assistant = await assistantSetting(ctx.tx, ctx, ctx.session.organizationId);
    return {
      ...meta,
      features: {
        ...meta.features,
        mcp: meta.features.mcp && allowed !== undefined,
        assistant: assistant.in_force,
      },
    };
  },
});

export const metaOperations = [getMeta];
