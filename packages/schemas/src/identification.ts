import type { IdentificationMethod, SignInFactors } from "./lists.ts";

/**
 * How a Decision's person was identified, as a person reads it (docs/security.md, Identification at
 * decision): the case history's identifiers and the Audit package say it the same way. No zod, so
 * the web app imports it.
 */
const methodText: Record<IdentificationMethod, string> = {
  signed_in: "Signed in",
  email_link: "Emailed link, single use",
  email_link_signed_in: "Emailed link, then signed in",
  participant_link: "Emailed link to an external participant, single use",
  participant_link_code:
    "Emailed link to an external participant, with an access code given another way",
  chat_connected: "A chat account connected by signing in to OfRecord",
  chat_same_tenant: "Teams, signed in to the organization's Microsoft Entra tenant",
  api_token: "API token",
  check: "A check",
  system: "The system",
  agent: "An agent OfRecord runs, as its own actor",
  app: "An installed app, by its own credential",
};

/** Issuers whose host names a provider people know by name. */
const knownHosts: [RegExp, string][] = [
  [/^login\.microsoftonline\.(com|us|de)$/, "Microsoft Entra ID"],
  [/^accounts\.google\.com$/, "Google"],
  [/(^|\.)okta(-gov)?\.com$/, "Okta"],
  [/(^|\.)login\.gov$/, "Login.gov"],
];

/**
 * A sign-in issuer as a person reads it: a provider known by name, else its host and path, so
 * "https://id.example.test/realms/acme" reads "id.example.test/realms/acme". An Entra issuer's path
 * holds the tenant's id, which the name stands for.
 */
export function providerName(issuer: string): string {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return issuer;
  }
  const known = knownHosts.find(([host]) => host.test(url.hostname));
  if (known) return known[1];
  return `${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

/** The platforms a chat account is connected on, as a person reads them. */
const chatNames: Record<string, string> = { teams: "Teams", slack: "Slack" };

/**
 * "Signed in through Microsoft Entra ID", "Emailed link, single use", "Slack, with an account
 * connected by signing in to OfRecord": a connected chat account names its platform, the Decision's
 * channel, where the caller passes it.
 */
export function identificationText(
  method: IdentificationMethod,
  provider: string | null,
  channel?: string,
): string {
  const platform = channel ? chatNames[channel] : undefined;
  if (method === "chat_connected" && platform)
    return `${platform}, with an account connected by signing in to OfRecord`;
  const text = methodText[method];
  return provider && (method === "signed_in" || method === "email_link_signed_in")
    ? `${text} through ${providerName(provider)}`
    : text;
}

/**
 * Authentication method references by the factor each proves (RFC 8176): something the person
 * knows, has, or is. `mfa` says outright that more than one was used.
 */
const factorOf: Record<string, "knows" | "has" | "is"> = {
  pwd: "knows",
  pin: "knows",
  kba: "knows",
  otp: "has",
  sms: "has",
  tel: "has",
  hwk: "has",
  swk: "has",
  sc: "has",
  fido: "has",
  face: "is",
  fpt: "is",
  iris: "is",
  retina: "is",
  vbm: "is",
};

/**
 * Authentication context classes that name a multi-factor sign-in: the OpenID PAPE policies, the
 * phishing-resistant classes (`phr`, `phrh`), and Login.gov's, which signs no one in with one factor.
 */
const multiFactorClasses = [
  /^http:\/\/schemas\.openid\.net\/pape\/policies\/2007\/06\/multi-factor(-physical)?$/,
  /^phrh?$/,
  /^urn:acr\.login\.gov:/,
  /^http:\/\/idmanagement\.gov\/ns\/assurance\/(ial|aal)\/[123]/,
];

/**
 * Whether a sign-in used more than one factor, from what the identity provider said of it: `multi`
 * when its methods say `mfa`, span two kinds of factor, or its class is one known to need several;
 * `single` when its methods name one kind only; null when the provider said neither, as many do
 * without configuration. A class OfRecord does not know never decides.
 */
export function signInFactorsOf(input: {
  methods: readonly string[] | null | undefined;
  contextClass: string | null | undefined;
}): SignInFactors | null {
  const methods = input.methods ?? [];
  const kinds = new Set(methods.map((m) => factorOf[m]).filter((k) => k !== undefined));
  if (methods.includes("mfa") || kinds.size >= 2) return "multi";
  const cls = input.contextClass;
  if (cls && multiFactorClasses.some((pattern) => pattern.test(cls))) return "multi";
  return kinds.size === 1 ? "single" : null;
}

const factorText: Record<SignInFactors, string> = {
  multi: "multi-factor",
  single: "single factor",
};

/** "4 minutes", "2 hours", "3 days"; "less than a minute" below one. */
function span(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  const [n, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1440
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1440), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/**
 * The identification with what the sign-in it rests on was: "Signed in through Okta, multi-factor,
 * 4 minutes before deciding", "Signed in through Keycloak, factors not stated". Only a method that
 * rests on a sign-in says more than `identificationText`.
 */
export function identificationDetail(d: {
  identification_method: IdentificationMethod;
  identity_provider: string | null;
  sign_in_factors: SignInFactors | null;
  signed_in_at: string | null;
  occurred_at: string;
  channel?: string;
}): string {
  const text = identificationText(d.identification_method, d.identity_provider, d.channel);
  if (
    d.identification_method !== "signed_in" &&
    d.identification_method !== "email_link_signed_in"
  ) {
    return text;
  }
  const factors = d.sign_in_factors ? factorText[d.sign_in_factors] : "factors not stated";
  const before = d.signed_in_at
    ? `, ${span(new Date(d.occurred_at).getTime() - new Date(d.signed_in_at).getTime())} before deciding`
    : "";
  return `${text}, ${factors}${before}`;
}
