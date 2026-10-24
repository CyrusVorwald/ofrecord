import { describe, expect, it } from "vitest";
import { signOutFormAction, signOutTarget } from "./sign-out.ts";

describe("where sign-out ends", () => {
  it("is the provider's sign-out origin, read once in the background, or none when it has no sign-out page", async () => {
    let asked = 0;
    const target = signOutTarget(
      {
        signOutUrl: async ({ postSignOutRedirectUri }) => {
          asked++;
          expect(postSignOutRedirectUri).toBe("https://app.example/auth/signed-out");
          return "https://idp.example/realms/x/logout?client_id=app";
        },
      },
      "https://app.example/work",
    );
    expect(await target.read()).toBe("https://idp.example");
    expect(target.current()).toBe("https://idp.example");
    expect(asked).toBe(1);
    const none = signOutTarget({ signOutUrl: async () => null }, "https://app.example");
    expect(await none.read()).toBeNull();
    expect(none.current()).toBeNull();
  });

  it("never holds a page while the provider is slow, and reads it again after it was away", async () => {
    let up = false;
    let release = () => {};
    const target = signOutTarget(
      {
        signOutUrl: () =>
          up
            ? Promise.resolve("https://idp.example/logout")
            : new Promise((_, reject) => {
                release = () => reject(new Error("The provider is away."));
              }),
      },
      "https://app.example",
    );
    expect(target.current()).toBeUndefined();
    release();
    expect(await target.read()).toBeUndefined();
    up = true;
    expect(await target.read()).toBe("https://idp.example");
    expect(target.current()).toBe("https://idp.example");
  });

  it("names the provider beside the app, the app alone, or nothing while unknown", () => {
    expect(signOutFormAction("https://idp.example")).toBe("form-action 'self' https://idp.example");
    expect(signOutFormAction(null)).toBe("form-action 'self'");
    expect(signOutFormAction(undefined)).toBeUndefined();
  });
});
