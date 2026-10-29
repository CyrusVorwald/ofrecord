import { z } from "zod";
import { since } from "../api-versions.ts";
import { contract } from "../registry.ts";

const apiVersion = z.string().meta({ description: "An API version: the date of its release." });

/** One operation the deployment serves, with the API version it arrived in. */
const MetaOperation = z.object({
  name: z.string(),
  since: apiVersion,
  /** Set once the operation is deprecated: from when, when it stops, and what replaces it. */
  deprecation: z
    .object({
      since: apiVersion,
      sunset: z.string().nullable(),
      replacement: z.string().nullable(),
    })
    .nullable(),
});

/**
 * What a deployment serves (ADR 0015, section 9; docs/api-surface.md, API versions): its build, its
 * API versions, its operations, what it and the caller's organization make available that no API
 * version expresses, and the MCP toolsets it offers.
 */
const MetaOutput = z
  .object({
    release: z.string(),
    api_versions: z.object({
      served: z.array(z.object({ version: apiVersion, breaking: z.boolean() })),
      newest: apiVersion,
      oldest: apiVersion,
    }),
    operations: z.array(MetaOperation),
    features: z.object({
      /** A model adapter answers typed decisions, so Checks can run. */
      model_decisions: z.boolean(),
      /**
       * A text completion adapter serves the assistant (ADR 0009, section 2); off, every AI feature
       * says it is unavailable in this deployment.
       */
      assistant: z.boolean(),
      /** Replies by email reach the organization. */
      inbound_mail: z.boolean(),
      webhooks: z.boolean(),
      /**
       * The deployment serves MCP; signed in, also that the caller's organization has allowed a
       * client, without which no client can sign in.
       */
      mcp: z.boolean(),
      /** The profile lets an MCP client take tier 4 operations. */
      mcp_tier4_enabled: z.boolean(),
      /** Approval cards reach people in Microsoft Teams (ADR 0014). */
      chat_teams: z.boolean(),
      /** Approval cards reach people in Slack, in each organization that added a workspace (ADR 0014). */
      chat_slack: z.boolean(),
      /**
       * OfRecord's own meetings: capture, the invitations it sends, and people's calendars, paused
       * in every deployment unless its profile turns them on (wave 6, slice C).
       */
      native_meetings: z.boolean(),
      /**
       * Where a person adds the deployment's own Teams app in Teams, its deep link in the profile's
       * Teams cloud (wave 7, SA-5); null where approval cards are not drawn in Teams.
       */
      teams_app_url: since(z.string().nullable(), "2026-10-21"),
    }),
    toolsets: z.array(
      z.object({
        name: z.string(),
        operations: z.array(z.string()),
        /** Whether `/mcp` serves it; every toolset is served at `/mcp/x/all` and its own address. */
        default: since(z.boolean(), "2026-10-21"),
      }),
    ),
  })
  .meta({ id: "MetaOutput" });

export const getMeta = contract({
  name: "get-meta",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/meta",
  anonymous: "deployment-meta",
  input: z.strictObject({}),
  output: MetaOutput,
  permissions: [],
  description:
    "What this deployment serves: its release, its API versions, each operation with the API version it arrived in, what this deployment makes available, and the MCP toolsets offered. Answered without sign-in too, with no `meta`, so a client can choose an API version before it signs in; every fact in it is the deployment's, but that signed in, `mcp` also says whether the caller's organization has allowed an MCP client.",
});

export const metaContracts = [getMeta] as const;
