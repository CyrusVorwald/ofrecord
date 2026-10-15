import { describe, expect, it } from "vitest";
import { isReservedAddress, reservedRefusingLookup } from "./addresses.ts";

/** The one classification every outbound request a member, an App, or a client names is held to. */
describe("reserved addresses", () => {
  it("refuses private, loopback, link-local, shared, documentation, benchmarking, and multicast IPv4", () => {
    for (const a of [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.0.2.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.19.255.255",
      "203.0.113.9",
      "224.0.0.1",
      "255.255.255.255",
    ])
      expect(isReservedAddress(a), a).toBe(true);
  });

  it("refuses every IPv6 form that carries or reaches an IPv4 address, and the private and local ranges", () => {
    for (const a of [
      "::",
      "::1",
      "::ffff:10.0.0.1",
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "::127.0.0.1",
      "::a00:1",
      "64:ff9b::a00:1",
      "64:ff9b:1::1",
      "2002:a00:1::1",
      "2001:db8::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fe9f::1",
      "febf::1",
      "fec0::1",
      "ff02::1",
      "fe80::1%en0",
    ])
      expect(isReservedAddress(a), a).toBe(true);
  });

  it("allows public addresses, an IPv4-mapped public one included", () => {
    for (const a of ["8.8.8.8", "93.184.216.34", "::ffff:8.8.8.8", "2606:4700::1111"])
      expect(isReservedAddress(a), a).toBe(false);
  });

  it("treats anything that is not an address as reserved", () => {
    for (const a of ["", "localhost", "example.com", "1.2.3"])
      expect(isReservedAddress(a), a).toBe(true);
  });

  it("refuses a name that resolves to a reserved address at the lookup the socket uses", async () => {
    const lookup = reservedRefusingLookup("No.");
    const answer = await new Promise<NodeJS.ErrnoException | null>((resolve) =>
      lookup("localhost", {}, (error) => resolve(error)),
    );
    expect(answer).toMatchObject({ code: "EADDRNOTAVAIL", message: "No." });
  });
});
