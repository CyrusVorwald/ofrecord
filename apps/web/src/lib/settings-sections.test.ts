// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Session } from "./session";
import {
  closedNow,
  isAccount,
  opensNow,
  SETTINGS_SECTIONS,
  sectionsFor,
} from "./settings-sections";

const components = join(import.meta.dirname, "../components");
/** Every component's source, its whitespace folded so a sentence wrapped across lines still reads whole. */
const sources = readdirSync(components, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".tsx") && !f.endsWith(".stories.tsx"))
  .map((f) => [f, readFileSync(join(components, f), "utf8").replace(/\s+/g, " ")] as const);

describe("a settings section's description", () => {
  it("is said once, under the section's heading (settings-layout.tsx), never again by its page", () => {
    expect(sources.length).toBeGreaterThan(100);
    const repeated = Object.entries(SETTINGS_SECTIONS).flatMap(([section, { description }]) =>
      sources
        .filter(([, source]) => source.includes(description.replace(/\s+/g, " ")))
        .map(([file]) => `${section}: ${file}`),
    );
    expect(repeated).toEqual([]);
  });
});

describe("a settings section that opens only with a feature", () => {
  it("does not open while native meetings are paused, by its address either (clarity critique)", () => {
    expect(opensNow("Calendar", false)).toBe(false);
    expect(opensNow("Calendar", true)).toBe(true);
    expect(opensNow("Notifications", false)).toBe(true);
  });

  it("sends a paused section's address elsewhere only once the description says it is paused", async () => {
    expect(await closedNow("Calendar", async () => false)).toBe(true);
    expect(await closedNow("Calendar", async () => true)).toBe(false);
    // The description unread: the page opens and says what failed, never an error at the address.
    expect(await closedNow("Calendar", () => Promise.reject(new Error("offline")))).toBe(false);
  });
});

/** A reader holding `organization` across the organization and `projects` in each Project. */
const reader = (
  organization: Session["permissions"]["organization"],
  projects: Session["permissions"]["projects"] = {},
): Session => ({
  actor: { id: "0190a000-0000-7000-8000-000000000001", kind: "member", display_name: "Ada" },
  organization: {
    id: "0190a000-0000-7000-8000-0000000000ff",
    name: "Example",
    short_name: null,
    slug: "example",
    time_zone: null,
  },
  member: {
    id: "0190a000-0000-7000-8000-0000000000dd",
    email: "ada@example.com",
    time_zone: "Europe/London",
    home_view: null,
    single_key_shortcuts: true,
    time_format: "24h",
    time_zone_chosen: false,
    theme: "system",
  },
  home: { kind: "inbox", project_slug: null, view_id: null, from: "default" },
  channel: "web",
  permissions: { organization, projects },
});

describe("the settings sections a reader sees", () => {
  it("sectionsFor shows a member only their own sections, and an administrator the organization's first", () => {
    const member = reader([], { "0190a000-0000-7000-8000-000000000201": ["project.read"] });
    expect(sectionsFor(member)).toEqual([
      "Profile",
      "Preferences",
      "Notifications",
      "Webhooks",
      "Connected accounts",
      "Connected clients",
    ]);
    const admin = reader([
      "org.manage",
      "org.members.manage",
      "org.definitions.manage",
      "project.manage",
      "project.definitions.manage",
      "project.read",
      "project.write",
      "project.export",
    ]);
    // The organization's sections first, then the reader's own; Webhooks is the organization's to
    // an administrator and a member's own to anyone else.
    expect(sectionsFor(admin)).toEqual([
      "Members",
      "Roles",
      "Projects",
      "Organization",
      "Integrations",
      "Apps",
      "Permissions",
      "Sign-in",
      "Webhooks",
      "Profile",
      "Preferences",
      "Notifications",
      "Connected accounts",
      "Connected clients",
    ]);
    expect(isAccount("Webhooks", admin)).toBe(false);
    expect(isAccount("Webhooks", member)).toBe(true);
  });
});
