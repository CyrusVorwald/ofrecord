import { describe, expect, it } from "vitest";
import { failure } from "../testing/fixtures";
import { ApiError } from "./api";
import { loadFoundSignedOut, signInUrl } from "./session";

const signedOut = new ApiError(401, failure("not_signed_in", "Sign in to continue.") as never);

describe("the session", () => {
  it("signs in and comes back to the page", () => {
    expect(signInUrl("/projects/purchasing/cases?x=1")).toBe(
      "/auth/sign-in?return_to=%2Fprojects%2Fpurchasing%2Fcases%3Fx%3D1",
    );
    expect(signInUrl("/", "example")).toBe("/auth/sign-in?return_to=%2F&organization=example");
  });

  it("sends the browser to sign in only when a route's loader found the session over", () => {
    expect(loadFoundSignedOut([{ status: "success" }, { status: "error", error: signedOut }])).toBe(
      true,
    );
    expect(loadFoundSignedOut([{ status: "success" }, { status: "pending" }])).toBe(false);
    expect(loadFoundSignedOut([{ status: "error", error: new Error("other") }])).toBe(false);
    // A failed read the loader did not make leaves no match in error.
    expect(loadFoundSignedOut([])).toBe(false);
  });
});
