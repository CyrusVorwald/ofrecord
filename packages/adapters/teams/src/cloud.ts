/**
 * Microsoft's hosts per cloud (ADR 0018, section 5; docs/deployment-profiles.md, Teams). The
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

export const clouds: Record<TeamsCloudName, TeamsCloud> = {
  commercial: { ...commercial, proactiveServiceUrl: "https://smba.trafficmanager.net/teams/" },
  gcc: { ...commercial, proactiveServiceUrl: "https://smba.infra.gcc.teams.microsoft.com/teams/" },
  "gcc-high": {
    ...government,
    proactiveServiceUrl: "https://smba.infra.gov.teams.microsoft.us/teams/",
  },
  dod: { ...government, proactiveServiceUrl: "https://smba.infra.dod.teams.microsoft.us/teams/" },
};
