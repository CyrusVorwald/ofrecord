import { randomUUID } from "node:crypto";
import {
  type Answered,
  type ChatCard,
  type ChatPort,
  type ChatTab,
  type Clock,
  PortError,
  type PortErrorCode,
  vendorClient,
} from "@ofrecord/ports";
import { type JSONWebKeySet, jwtVerify } from "jose";
import type { TeamsCloud } from "./cloud.ts";
import { heldKeys } from "./keys.ts";
import { appToken, withToken } from "./token.ts";

/**
 * OfRecord as a tab in Teams, for a boundary Teams cannot reach (ADR 0014, Boundary installs): a
 * Teams app with no bot. The person's own Teams client loads OfRecord's web app in a personal tab
 * inside the agency's network and signs them in by Teams single sign-on; OfRecord tells them of
 * what needs them through Microsoft Graph's activity feed (`sendActivityNotification`), an
 * outbound call to the cloud's Graph host, whose entry opens the tab at the Assignment. Nothing
 * comes in from Teams, so this port refuses every request and draws no decision button: the
 * decision is made on OfRecord's own page.
 */
export interface TeamsTabOptions {
  cloud: TeamsCloud;
  /** The Teams app's Entra application id: the tab's SSO audience, and the app the deep links open. */
  appId: string;
  /** The tenant the app is registered in, whose Graph token it uses and whose sign-ins it takes. */
  tenantId: string;
  appSecret: string;
  /** The deployment's public origin, whose application ID URI the SSO token is for. */
  publicUrl: string;
  clock: Clock;
  /** Where a failed read of the tenant's keys goes while the held ones serve. */
  log?: (message: string) => void;
}

const TIMEOUT_MS = 5000;
/** The tenant's published keys; a refusal of them is `provider_error`, never a sign-in that does not hold. */
const signInKeys = vendorClient({
  who: "Microsoft sign-in service",
  timeoutMs: TIMEOUT_MS,
  refusal: () => "provider_error",
});

/** The static tab every deep link opens, as the app package names it. */
export const WORK_TAB = "work";

/** The tab's SSO audience: the app's application ID URI on the deployment's host. */
export const applicationIdUri = (publicUrl: string, appId: string) =>
  `api://${new URL(publicUrl).host}/${appId}`;

/**
 * Teams single sign-on for the tab (https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-token-graph-api):
 * the token `getAuthToken` gives, an Entra token for the app's application ID URI, verified
 * against the tenant's published keys: RS256, issued by the tenant (version 2 tokens only, so the
 * registration sets `accessTokenAcceptedVersion` to 2), for the app and its `access_as_user`
 * scope, in its lifetime with five minutes' skew. It names the person by tenant and Entra object id, which
 * OfRecord matches against the same two claims stored at sign-in, never by an address.
 */
/** The delegated scope the app registration exposes for the tab's single sign-on. */
export const TAB_SCOPE = "access_as_user";

/**
 * Why a verified token's claims name no one, or null: a person of the tenant, by object id, issued
 * for the scope the app exposes for its tab (`webApplicationInfo`), as the Teams SDK's validator
 * requires one (`jwt-validator.ts`), so a token for the app issued for another scope is not one.
 */
function claimsRefusal(payload: Record<string, unknown>, tenantId: string): string | null {
  if (payload.tid !== tenantId || typeof payload.oid !== "string" || !payload.oid)
    return "it names no person of the tenant";
  const scopes = typeof payload.scp === "string" ? payload.scp.split(" ") : [];
  return scopes.includes(TAB_SCOPE) ? null : `it was not issued for ${TAB_SCOPE}`;
}

export function tabSignIn(options: Omit<TeamsTabOptions, "appSecret">): ChatTab {
  const { cloud, tenantId, clock } = options;
  const issuer = `${cloud.loginEndpoint}/${tenantId}/v2.0`;
  const audience = [applicationIdUri(options.publicUrl, options.appId), options.appId];
  const withKeys = heldKeys({
    who: "Microsoft sign-in service",
    clock,
    ...(options.log ? { log: options.log } : {}),
    read: async () => {
      const url = `${cloud.loginEndpoint}/${encodeURIComponent(tenantId)}/discovery/v2.0/keys`;
      return (await signInKeys.ok(url)).json() as unknown as JSONWebKeySet;
    },
  });
  return {
    async signIn(token) {
      const refused = (why: string, cause?: unknown) =>
        new PortError("invalid_token", `The Teams sign-in was refused: ${why}.`, { cause });
      if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw refused("it is not a signed token");
      // The keys are read outside the refusal below, so a key service that is away is never a bad
      // sign-in, and a key Entra rotated in is read once more before the token is refused.
      const { payload } = await withKeys(async ({ set }) => {
        try {
          return await jwtVerify(token, set, {
            algorithms: ["RS256"],
            issuer,
            audience,
            clockTolerance: 300,
            currentDate: clock.now(),
          });
        } catch (error) {
          throw refused("its token does not hold", error);
        }
      });
      const why = claimsRefusal(payload, tenantId);
      if (why) throw refused(why);
      const name = typeof payload.name === "string" ? payload.name : undefined;
      return { tenantId, userId: payload.oid as string, ...(name ? { name } : {}) };
    },
  };
}

/**
 * The deep link an activity feed entry opens: the app's work tab, at the OfRecord page the card
 * links to (its path, as the tab's `subPageId`), on the cloud's Teams client
 * (https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/build-and-test/deep-link-application).
 */
/** Where a person adds the app in Teams, its deep link in the cloud (wave 7, SA-5). */
export const appLink = (cloud: TeamsCloud, appId: string): string =>
  `${cloud.teamsWeb}/l/app/${encodeURIComponent(appId)}`;

function tabLink(cloud: TeamsCloud, appId: string, url: string): string {
  const page = new URL(url);
  const link = new URL(`${cloud.teamsWeb}/l/entity/${encodeURIComponent(appId)}/${WORK_TAB}`);
  link.searchParams.set("webUrl", page.toString());
  link.searchParams.set(
    "context",
    JSON.stringify({ subEntityId: `${page.pathname}${page.search}` }),
  );
  return link.toString();
}

/** Graph's refusals: the app not installed for the person, or the person gone, is `gone`. */
const refusalOf = ({ status }: Answered): PortErrorCode => {
  if (status === 403 || status === 404) return "gone";
  return status === 429 ? "rate_limited" : "provider_error";
};

/** Graph's activity feed. */
const feed = vendorClient({
  who: "Microsoft Graph API",
  timeoutMs: TIMEOUT_MS,
  refusal: refusalOf,
});

/**
 * The activity feed entry a card becomes: what it asks, and the tab at its page. A card with no
 * page to open is `invalid_input`, since the tab decides nothing in place and an entry must open
 * somewhere.
 */
function notificationOf(cloud: TeamsCloud, appId: string, card: ChatCard) {
  const open = card.actions.find((a) => a.kind === "open");
  if (!open)
    throw new PortError("invalid_input", "A Teams activity feed entry needs a page to open.");
  return {
    topic: {
      source: "text",
      value: card.title.slice(0, 200),
      webUrl: tabLink(cloud, appId, open.url),
    },
    activityType: "systemDefault",
    previewText: { content: card.summary.slice(0, 150) },
    templateParameters: [{ name: "systemDefaultText", value: card.summary.slice(0, 150) }],
  };
}

export function teamsTab(options: TeamsTabOptions): ChatPort {
  const { cloud, appId } = options;
  const graphToken = appToken({ ...options, scope: `${cloud.graph}/.default` });

  return {
    platform: "teams",
    inbound: false,
    appUrl: appLink(cloud, appId),
    tab: tabSignIn(options),

    async receive() {
      throw new PortError(
        "invalid_token",
        "The request to Teams was refused: this deployment takes nothing from Teams.",
      );
    },

    // Nothing is ever answered: no request is read. A card drawn here would carry no button.
    answer: () => ({ status: 404, body: null }),

    async post(to, card) {
      const url = `${cloud.graph}/v1.0/users/${encodeURIComponent(to.user.userId)}/teamwork/sendActivityNotification`;
      const body = JSON.stringify(notificationOf(cloud, appId, card));
      // A 401 asks for a new token once, as every Graph call of the Teams package does.
      await withToken(graphToken, (bearer) =>
        feed.ok(url, {
          method: "POST",
          body,
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        }),
      );
      // An activity feed entry has no id Graph answers, and is never rewritten.
      return {
        serviceUrl: cloud.graph,
        conversationId: to.user.userId,
        messageId: `activity:${randomUUID()}`,
      };
    },

    // A feed entry stands as sent: what changed since is on the page it opens.
    async update() {},
  };
}
