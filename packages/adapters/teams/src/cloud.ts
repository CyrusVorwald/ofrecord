/**
 * Microsoft's hosts per cloud (ADR 0014, section 4; docs/deployment-profiles.md, Teams). The
 * values are Microsoft's own: the Teams SDK's cloud presets (microsoft/teams.ts,
 * packages/api/src/auth/cloud-environment.ts, `PUBLIC`, `US_GOV`, `US_GOV_DOD`) and the proactive
 * service addresses of https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/conversations/send-proactive-messages.
 * GCC runs on commercial Azure and differs only in where a conversation is opened; GCC High and DoD
 * are Azure Government, where the bot must be registered.
 */
export interface TeamsCloud {
  /** Where the bot gets its own token: Entra's sign-in host. */
  loginEndpoint: string;
  /** The scope of the bot's token for the Bot Connector. */
  botScope: string;
  /** The Bot Connector's OpenID metadata, whose keys sign every inbound request. */
  openIdMetadataUrl: string;
  /** The issuer of every inbound token. */
  tokenIssuer: string;
  /** Where a conversation with a person is opened when the app has not heard from them yet. */
  proactiveServiceUrl: string;
  /**
   * Microsoft Graph, which a boundary's tab sends activity feed notifications through
   * (https://learn.microsoft.com/en-us/graph/deployments, national cloud endpoints).
   */
  graph: string;
  /** The Teams web client, whose `/l/entity/` deep links open the app's tab. */
  teamsWeb: string;
  /**
   * The Teams clients that may frame OfRecord's tab, its `frame-ancestors`
   * (https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/tab-requirements).
   */
  frameAncestors: string[];
}

export const teamsClouds = ["commercial", "gcc", "gcc-high", "dod"] as const;
export type TeamsCloudName = (typeof teamsClouds)[number];

const commercial = {
  loginEndpoint: "https://login.microsoftonline.com",
  botScope: "https://api.botframework.com/.default",
  openIdMetadataUrl: "https://login.botframework.com/v1/.well-known/openidconfiguration",
  tokenIssuer: "https://api.botframework.com",
};

const government = {
  loginEndpoint: "https://login.microsoftonline.us",
  botScope: "https://api.botframework.us/.default",
  openIdMetadataUrl: "https://login.botframework.azure.us/v1/.well-known/openidconfiguration",
  tokenIssuer: "https://api.botframework.us",
};

/** Teams on the web and on the desktop, and Microsoft 365, where a commercial or GCC tab runs. */
const commercialFrames = [
  "https://teams.microsoft.com",
  "https://*.teams.microsoft.com",
  "https://*.cloud.microsoft",
  "https://*.office.com",
];

export const clouds: Record<TeamsCloudName, TeamsCloud> = {
  commercial: {
    ...commercial,
    proactiveServiceUrl: "https://smba.trafficmanager.net/teams/",
    graph: "https://graph.microsoft.com",
    teamsWeb: "https://teams.microsoft.com",
    frameAncestors: commercialFrames,
  },
  gcc: {
    ...commercial,
    proactiveServiceUrl: "https://smba.infra.gcc.teams.microsoft.com/teams/",
    graph: "https://graph.microsoft.com",
    teamsWeb: "https://teams.microsoft.com",
    frameAncestors: commercialFrames,
  },
  "gcc-high": {
    ...government,
    proactiveServiceUrl: "https://smba.infra.gov.teams.microsoft.us/teams/",
    graph: "https://graph.microsoft.us",
    teamsWeb: "https://gov.teams.microsoft.us",
    frameAncestors: ["https://gov.teams.microsoft.us", "https://*.gov.teams.microsoft.us"],
  },
  dod: {
    ...government,
    proactiveServiceUrl: "https://smba.infra.dod.teams.microsoft.us/teams/",
    graph: "https://dod-graph.microsoft.us",
    teamsWeb: "https://dod.teams.microsoft.us",
    frameAncestors: ["https://dod.teams.microsoft.us", "https://*.dod.teams.microsoft.us"],
  },
};
