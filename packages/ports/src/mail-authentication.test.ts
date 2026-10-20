import { describe, expect, it } from "vitest";
import { mailSenderAuthenticated, sesSenderAuthenticated } from "./mail-authentication.ts";

const h = (name: string, value: string) => ({ name, value });

describe("a mail's sender, as its receiving server authenticated it (SB-3)", () => {
  it("counts Exchange's own tenant, and a DMARC or composite pass the receiving server wrote", () => {
    expect(mailSenderAuthenticated([h("X-MS-Exchange-Organization-AuthAs", "Internal")])).toBe(
      true,
    );
    expect(
      mailSenderAuthenticated([
        h(
          "Authentication-Results",
          "spf=pass smtp.mailfrom=cedarpike.example; dkim=pass; dmarc=pass action=none header.from=cedarpike.example;compauth=pass",
        ),
      ]),
    ).toBe(true);
    expect(
      mailSenderAuthenticated([
        h("Authentication-Results", "amazonses.com; spf=pass; dkim=pass; dmarc=pass"),
      ]),
    ).toBe(true);
    expect(sesSenderAuthenticated({ dmarcVerdict: { status: "PASS" } })).toBe(true);
    expect(sesSenderAuthenticated({ dmarcVerdict: { status: "FAIL" } })).toBe(false);
  });

  it("counts nothing else: no headers, an outside AuthAs, SPF alone, a fail, or a forged lower header", () => {
    expect(mailSenderAuthenticated([])).toBe(false);
    expect(mailSenderAuthenticated([h("X-MS-Exchange-Organization-AuthAs", "Anonymous")])).toBe(
      false,
    );
    expect(
      mailSenderAuthenticated([h("Authentication-Results", "spf=pass; dkim=pass; dmarc=none")]),
    ).toBe(false);
    expect(
      mailSenderAuthenticated([
        h("Authentication-Results", "spf=fail; dmarc=fail action=quarantine; compauth=fail"),
      ]),
    ).toBe(false);
    expect(
      mailSenderAuthenticated([
        h("Authentication-Results", "spf=fail; dmarc=fail"),
        h("Authentication-Results", "mx.attacker.example; dmarc=pass"),
      ]),
    ).toBe(false);
  });
});
