import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { isReservedAddress, reservedRefusingLookup } from "@ofrecord/ports";
import type { WebhookDestinations } from "../registry/definition.ts";

/**
 * Where a webhook or a callback may send (ADR 0014, section 2; docs/security.md, Webhooks), checked
 * when it is made and again at every connection: in SaaS a public host over https, never an
 * address that resolves to a private, loopback, link-local, or reserved range, which would let a
 * subscriber reach inside OfRecord's network (server-side request forgery); in a boundary only a
 * host on the profile's list; in dev local receivers too, over http. The check at connection runs
 * inside the socket's own name lookup, so a name that resolves differently a second time (DNS
 * rebinding) is refused at the address actually used.
 */

/**
 * A URL's host as the address checks compare it: without an IPv6 address's brackets. The URL
 * parser already lowercases an http or https host, so nothing else is needed.
 */
export const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, "");

/** Why an address may not be sent to, or null: its scheme, its credentials, or its host. */
export function addressRefusal(raw: string, rules: WebhookDestinations): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Enter a full address, such as https://hooks.example.com/ofrecord.";
  }
  if (url.protocol !== "https:" && !(rules.http && url.protocol === "http:"))
    return "The address must start with https://.";
  if (url.username || url.password) return "The address cannot carry a user name or password.";
  const host = hostOf(url);
  if (rules.hosts && !rules.hosts.includes(host))
    return `This deployment sends only to the hosts its profile lists, and ${host} is not one.`;
  if (!rules.private_addresses && isIP(host) !== 0 && isReservedAddress(host))
    return "The address is a private or reserved one, which OfRecord does not send to.";
  return null;
}

const privateRefusal =
  "The address resolves to a private or reserved one, which OfRecord does not send to.";

/** Every address a host name resolves to. */
const resolveAll = (host: string): Promise<LookupAddress[]> =>
  new Promise((resolve, reject) =>
    dnsLookup(host, { all: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses),
    ),
  );

/**
 * Checks an address now, its name resolved where the profile refuses private addresses: answers the
 * sentence that refuses it, or null. A name that does not resolve is refused, so a typo is caught
 * when the webhook is made.
 */
export async function destinationRefusal(
  raw: string,
  rules: WebhookDestinations,
): Promise<string | null> {
  const refused = addressRefusal(raw, rules);
  if (refused || rules.private_addresses) return refused;
  const host = hostOf(new URL(raw));
  if (isIP(host) !== 0) return null;
  try {
    const addresses = await resolveAll(host);
    return addresses.some((a) => isReservedAddress(a.address)) ? privateRefusal : null;
  } catch {
    return `${host} could not be found.`;
  }
}

/**
 * The `lookup` a delivery's socket uses: the system's, refused at the address actually used when the
 * profile refuses private addresses and any address it answers is one.
 */
export function guardedLookup(rules: WebhookDestinations): LookupFunction {
  return rules.private_addresses ? dnsLookup : reservedRefusingLookup(privateRefusal);
}
