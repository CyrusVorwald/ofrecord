import { describe, expect, it } from "vitest";
import { signRequest } from "./sigv4.ts";

describe("SigV4", () => {
  // AWS's own test suite, case get-vanilla (aws-sig-v4-test-suite).
  it("signs AWS's get-vanilla request as AWS's test suite does", () => {
    const signed = signRequest({
      method: "GET",
      url: new URL("https://example.amazonaws.com/"),
      headers: {},
      body: "",
      region: "us-east-1",
      service: "service",
      credentials: {
        accessKeyId: "AKIDEXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      },
      at: new Date("2015-08-30T12:36:00Z"),
    });
    expect(signed.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    );
  });

  it("signs the session token with the rest", () => {
    const signed = signRequest({
      method: "POST",
      url: new URL("https://email.us-gov-west-1.amazonaws.com/v2/email/outbound-emails"),
      headers: { "Content-Type": "application/json" },
      body: "{}",
      region: "us-gov-west-1",
      service: "ses",
      credentials: { accessKeyId: "AK", secretAccessKey: "S", sessionToken: "T" },
      at: new Date("2026-10-11T00:00:00Z"),
    });
    expect(signed["x-amz-security-token"]).toBe("T");
    expect(signed.authorization).toContain(
      "SignedHeaders=content-type;host;x-amz-date;x-amz-security-token",
    );
  });
});
