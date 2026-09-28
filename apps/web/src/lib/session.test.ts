import { describe, expect, it } from "vitest";
import { failure } from "../testing/fixtures";
import { ApiError } from "./api";
import { afterSignedOutRead, signInUrl } from "./session";

const signedOut = new ApiError(401, failure("not_signed_in", "Sign in to continue.") as never);

describe("the session", () => {
  it("signs in and comes back to the page", () => {
    expect(signInUrl("/projects/purchasing/cases?x=1")).toBe(
      "/auth/sign-in?return_to=%2Fprojects%2Fpurchasing%2Fcases%3Fx%3D1",
    );
    expect(signInUrl("/", "example")).toBe("/auth/sign-in?return_to=%2F&organization=example");
  });

  it("sends the browser to sign in only from a first read, never from a read already on screen", () => {
    const read = (data: unknown, queryKey: unknown[] = ["case", "c", "detail"]) => ({
      queryKey,
      state: { data },
    });
    expect(afterSignedOutRead(signedOut, read(undefined))).toBe("redirect");
    expect(afterSignedOutRead(signedOut, read({ title: "Northwind" }))).toBe("notice");
    expect(afterSignedOutRead(signedOut, read(undefined, ["case", "c", "preview"]))).toBe("notice");
    expect(afterSignedOutRead(new Error("other"), read(undefined))).toBeNull();
  });
});
