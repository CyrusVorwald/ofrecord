import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

/**
 * The one classification of addresses OfRecord never connects out to on someone else's say-so
 * (docs/security.md, server-side request forgery): private, loopback, link-local, shared,
 * documentation, benchmarking, multicast, reserved, and every IPv6 form that carries or reaches an
 * IPv4 address (mapped, compatible, NAT64, 6to4) or a site-local one. A webhook's or callback's
 * receiver and a client's metadata document are both checked here, so a range added once guards
 * every outbound request a member, an App, or a client names.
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
  // IPv4-compatible (`::a.b.c.d`, deprecated), the unspecified address and loopback among them.
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  reserved.addSubnet(net, prefix, "ipv6");

/** The IPv4 address an IPv4-mapped IPv6 one (`::ffff:a.b.c.d`, in either spelling) carries, or null. */
function mappedIpv4(address: string): string | null {
  let host: string;
  try {
    host = new URL(`http://[${address}]/`).hostname;
  } catch {
    return null;
  }
  const mapped = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(host);
  if (!mapped) return null;
  const [high, low] = [
    Number.parseInt(mapped[1] as string, 16),
    Number.parseInt(mapped[2] as string, 16),
  ];
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/**
 * Whether an address is not on the public internet: one of the ranges above, an IPv4-mapped form of
 * one, or anything that is not an IP address at all, a scoped (`%zone`) one included.
 */
export function isReservedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return reserved.check(address, "ipv4");
  if (family !== 6 || address.includes("%")) return true;
  const v4 = mappedIpv4(address);
  return v4 === null ? reserved.check(address, "ipv6") : reserved.check(v4, "ipv4");
}

/**
 * A socket's `lookup` that refuses, with `refusal` as its message and code `EADDRNOTAVAIL`, a name
 * any of whose addresses is reserved. The connection then uses the very address this lookup
 * answered, so a name that resolves differently a second time (DNS rebinding) cannot slip past a
 * check made earlier.
 */
export function reservedRefusingLookup(refusal: string): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, []);
      if (addresses.length === 0 || addresses.some((a) => isReservedAddress(a.address)))
        return callback(Object.assign(new Error(refusal), { code: "EADDRNOTAVAIL" }), []);
      if (options.all) return callback(null, addresses);
      const first = addresses[0] as LookupAddress;
      return callback(null, first.address, first.family);
    });
  };
}
