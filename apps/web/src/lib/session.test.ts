import { describe, expect, it } from "vitest";
import { failure } from "../testing/fixtures";
import { ApiError } from "./api";
import { loadFoundSignedOut, mayRun, type Session, signInUrl } from "./session";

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

  it("may run an operation when the organization's and the project's grants hold what it needs", () => {
    const reader = (organization: string[], projects: Record<string, string[]>) =>
      ({ permissions: { organization, projects } }) as Session;
    const reads = reader([], { p1: ["project.read"] });
    const writes = reader([], { p1: ["project.read", "project.write"] });
    const everywhere = reader(["project.write"], {});
    expect(mayRun(reads, "p1", "start-case")).toBe(false);
    expect(mayRun(writes, "p1", "start-case")).toBe(true);
    expect(mayRun(writes, "p2", "start-case")).toBe(false);
    expect(mayRun(everywhere, "p2", "start-case")).toBe(true);
    // An operation that needs nothing is anyone's.
    expect(mayRun(reads, "p2", "whoami")).toBe(true);
  });
});
