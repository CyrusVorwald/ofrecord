import { describe, expect, it } from "vitest";
import { der, derChildren, readDer, readOid } from "./der.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("DER", () => {
  it("encodes an object identifier whose second arc under 2 is 48 or more in base 128", () => {
    // 2.999.3: 40 * 2 + 999 = 1079 = 0x88 0x37 (X.690, 8.19.5's example).
    expect(hex(der.oid("2.999.3"))).toBe("0603883703");
    expect(hex(der.oid("1.2.840.113549.1.9.4"))).toBe("06092a864886f70d010904");
    for (const oid of ["2.999.3", "2.48.1", "1.3.6.1.5.5.7.3.8", "0.9.2342"]) {
      const bytes = der.oid(oid);
      expect(readOid(bytes, readDer(bytes))).toBe(oid);
    }
  });

  it("writes UTCTime only from 1950 through 2049 and GeneralizedTime outside (RFC 5280, 4.1.2.5)", () => {
    expect(der.time(new Date("1949-12-31T23:59:59Z"))[0]).toBe(0x18);
    expect(der.time(new Date("1950-01-01T00:00:00Z"))[0]).toBe(0x17);
    expect(der.time(new Date("2049-12-31T23:59:59Z"))[0]).toBe(0x17);
    expect(der.time(new Date("2050-01-01T00:00:00Z"))[0]).toBe(0x18);
  });

  it("encodes negative integers in their shortest two's complement", () => {
    expect(hex(der.integer(-1))).toBe("0201ff");
    expect(hex(der.integer(-128))).toBe("020180");
    expect(hex(der.integer(-129))).toBe("0202ff7f");
    expect(hex(der.integer(128))).toBe("02020080");
  });

  it("refuses a child that runs past its parent, and a high tag number", () => {
    // A SEQUENCE of 3 bytes whose child claims 5.
    const lying = Uint8Array.of(0x30, 0x03, 0x04, 0x05, 0x00, 0x00, 0x00, 0x00);
    expect(() => derChildren(lying, readDer(lying))).toThrow(RangeError);
    expect(() => readDer(Uint8Array.of(0x1f, 0x01, 0x00))).toThrow(RangeError);
  });
});
