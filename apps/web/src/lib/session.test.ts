import { describe, expect, it } from "vitest";
import { failure } from "../testing/fixtures";
import { ApiError } from "./api";
import {
  administers,
  isMember,
  loadFoundSignedOut,
  managesDefinitions,
  managesProject,
  mayDelegate,
  mayGrant,
  mayRun,
  mayStartCase,
  type Session,
  seesSettings,
  signInUrl,
} from "./session";

const reader = (organization: string[], projects: Record<string, string[]>) =>
  ({ permissions: { organization, projects } }) as Session;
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
    const reads = reader([], { p1: ["project.read"] });
    const writes = reader([], { p1: ["project.read", "project.write"] });
    const everywhere = reader(["project.write"], {});
    expect(mayRun(reads, "start-case", "p1")).toBe(false);
    expect(mayRun(writes, "start-case", "p1")).toBe(true);
    expect(mayRun(writes, "start-case", "p2")).toBe(false);
    expect(mayRun(everywhere, "start-case", "p2")).toBe(true);
    // An operation that needs nothing is anyone's.
    expect(mayRun(reads, "whoami", "p2")).toBe(true);
    // Without a project, only the organization's grants count.
    expect(mayRun(writes, "start-case")).toBe(false);
    expect(mayRun(everywhere, "start-case")).toBe(true);
  });

  it("starts no case in an archived project, whatever the reader holds", () => {
    const writes = reader([], { p1: ["project.read", "project.write"] });
    expect(mayStartCase(writes, { id: "p1", archived_at: null })).toBe(true);
    expect(mayStartCase(writes, { id: "p1", archived_at: "2026-10-06T00:00:00Z" })).toBe(false);
    expect(mayStartCase(reader([], {}), { id: "p1", archived_at: null })).toBe(false);
  });

  it("changes an organization's object's attributes only with definitions held across it", () => {
    const inProject = reader([], { p1: ["project.read", "project.definitions.manage"] });
    const across = reader(["project.definitions.manage"], {});
    // A project's object: its project's grant is enough.
    expect(mayRun(inProject, "create-attribute", "p1")).toBe(true);
    // The organization's, such as Party, named with no project: only a grant across it.
    expect(mayRun(inProject, "create-attribute")).toBe(false);
    expect(mayRun(across, "create-attribute")).toBe(true);
  });

  it("administers with an organization permission or project.manage anywhere", () => {
    for (const permission of ["org.manage", "org.members.manage", "org.definitions.manage"])
      expect(administers(reader([permission], {}))).toBe(true);
    expect(mayGrant(reader(["org.definitions.manage"], {}))).toBe(false);
    expect(administers(reader(["project.manage"], {}))).toBe(true);
    expect(administers(reader([], { p1: ["project.read", "project.manage"] }))).toBe(true);
    expect(administers(reader(["org.audit.read", "project.write"], { p1: ["project.read"] }))).toBe(
      false,
    );
  });

  it("sees the settings to delegate with project.assignments.complete anywhere, administering nothing", () => {
    // The purchase request's Requester, as its template grants it, and a Viewer.
    const requester = reader([], {
      p1: ["project.read", "project.write", "project.assignments.complete"],
    });
    const viewer = reader([], { p1: ["project.read"] });
    expect([mayDelegate(requester), administers(requester), seesSettings(requester)]).toEqual([
      true,
      false,
      true,
    ]);
    expect([mayDelegate(viewer), seesSettings(viewer)]).toEqual([false, false]);
    expect(seesSettings(reader(["org.manage"], {}))).toBe(true);
    // A Member who may do neither still sees their own notification settings.
    const member = {
      id: "m",
      email: "v@example.com",
      time_zone: null,
      home_view: null,
      single_key_shortcuts: true,
      time_format: "24h" as const,
      time_zone_chosen: false,
      theme: "system" as const,
    };
    expect([
      isMember(viewer),
      isMember({ ...viewer, member }),
      seesSettings({ ...viewer, member }),
    ]).toEqual([false, true, true]);
  });

  it("manages a project with project.manage, or with the permissions to enable a template in it", () => {
    const projectAdministrator = reader([], { p1: ["project.read", "project.manage"] });
    const definitions = reader(["org.definitions.manage"], { p1: ["project.definitions.manage"] });
    const requester = reader([], { p1: ["project.read", "project.write"] });
    expect(managesProject(projectAdministrator, "p1")).toBe(true);
    expect(managesProject(projectAdministrator, "p2")).toBe(false);
    expect(managesProject(definitions, "p1")).toBe(true);
    expect(managesProject(requester, "p1")).toBe(false);
  });

  it("reaches a project's settings with project.definitions.manage alone, to its processes", () => {
    const manager = reader([], { p1: ["project.read", "project.definitions.manage"] });
    expect(managesProject(manager, "p1")).toBe(true);
    expect(managesProject(manager, "p2")).toBe(false);
    expect([managesDefinitions(manager, "p1"), managesDefinitions(manager, "p2")]).toEqual([
      true,
      false,
    ]);
    expect(administers(manager)).toBe(true);
    expect(administers(reader(["project.definitions.manage"], {}))).toBe(true);
  });
});
