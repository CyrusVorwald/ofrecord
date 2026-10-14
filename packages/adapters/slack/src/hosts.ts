/**
 * Where Slack is (ADR 0014, section 4; docs/deployment-profiles.md, Slack): commercial Slack at
 * `slack.com`, or GovSlack at `slack-gov.com`, which has its own app console, OAuth, Web API, and
 * response URLs (https://docs.slack.dev/govslack/). The profile names one; nothing a request says
 * moves the adapter to another.
 */
export interface SlackHost {
  /** The Web API's root, ending in a slash: `https://slack.com/api/`. */
  api: string;
  /** Where a browser adds the app to a workspace: OAuth v2's authorize page. */
  installUrl: string;
  /** Where a browser signs in with Slack: OpenID Connect's authorize page. */
  signInUrl: string;
  /**
   * What every `response_url` Slack sends starts with (`https://hooks.slack.com/`). A press's reply
   * goes only to one that does, so a signed but strange URL can never make the API call elsewhere.
   */
  replyPrefix: string;
  /** The issuer a Sign in with Slack ID token names: `https://slack.com`. */
  issuer: string;
}

export const slackHostNames = ["slack.com", "slack-gov.com"] as const;
export type SlackHostName = (typeof slackHostNames)[number];

/** Slack's addresses on one domain, or a stand-in's under one origin and path (the fake). */
export function slackHost(domain: SlackHostName): SlackHost {
  return {
    api: `https://${domain}/api/`,
    installUrl: `https://${domain}/oauth/v2/authorize`,
    signInUrl: `https://${domain}/openid/connect/authorize`,
    replyPrefix: `https://hooks.${domain}/`,
    issuer: `https://${domain}`,
  };
}
