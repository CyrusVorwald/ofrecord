import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";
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

const reserved = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  reserved.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  reserved.addSubnet(net, prefix, "ipv6");

/** Whether an address is private, loopback, link-local, or otherwise not on the public internet. */
export function isReservedAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return reserved.check(mapped, "ipv4");
  const family = isIP(address);
  if (family === 0) return true;
  return reserved.check(address, family === 4 ? "ipv4" : "ipv6");
}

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
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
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
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0) return null;
  try {
    const addresses = await resolveAll(host);
    return addresses.some((a) => isReservedAddress(a.address)) ? privateRefusal : null;
  } catch {
    return `${host} could not be found.`;
  }
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * The `lookup` a delivery's socket uses: the system's, then refused when the profile refuses private
 * addresses and any address it answers is one.
 */
export function guardedLookup(rules: WebhookDestinations) {
  return (hostname: string, options: { all?: boolean }, callback: LookupCallback): void => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, []);
      if (!rules.private_addresses && addresses.some((a) => isReservedAddress(a.address))) {
        const refused = Object.assign(new Error(privateRefusal), { code: "EADDRNOTAVAIL" });
        return callback(refused, []);
      }
      if (options.all) return callback(null, addresses);
      const first = addresses[0] as LookupAddress;
      return callback(null, first.address, first.family);
    });
  };
}
