import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LANDING_HREF, landingHref } from "./citation-landing.ts";

describe("where a citation opens", () => {
  const c = "0190a000-0000-7000-8000-000000000001";
  it("names each place as the web's routes do, and only OfRecord's own paths", () => {
    const hrefs = [
      landingHref({ to: "case", project_slug: "purchasing", case_id: c, tab: "history" }),
      landingHref({
        to: "case",
        project_slug: "purchasing",
        case_id: c,
        tab: "evidence",
        file: "e1",
      }),
      landingHref({ to: "case", project_slug: "purchasing", case_id: c, requirement: "budget" }),
      landingHref({
        to: "meeting",
        project_slug: "purchasing",
        case_id: c,
        meeting_id: "m1",
        segment: "s1",
      }),
      landingHref({ to: "page", project_slug: "purchasing", case_id: c, page_id: "p1" }),
      landingHref({
        to: "policy",
        project_slug: "purchasing",
        policy_slug: "procurement",
        version: 3,
      }),
      landingHref({
        to: "record",
        project_slug: "purchasing",
        object_slug: "parties",
        record_id: "r1",
      }),
    ];
    expect(hrefs).toEqual([
      `/projects/purchasing/cases/${c}?tab=history`,
      `/projects/purchasing/cases/${c}?tab=evidence&file=e1`,
      `/projects/purchasing/cases/${c}?requirement=budget`,
      `/projects/purchasing/cases/${c}/meetings/m1?segment=s1`,
      `/projects/purchasing/cases/${c}/pages/p1`,
      "/projects/purchasing/policies/procurement/versions/3",
      "/projects/purchasing/objects/parties/records/r1",
    ]);
    for (const h of hrefs) expect(h).toMatch(LANDING_HREF);
    expect("https://elsewhere.example/projects/x").not.toMatch(LANDING_HREF);
    expect("javascript:alert(1)").not.toMatch(LANDING_HREF);
  });

  // A Requirement's id is an author's string, so a space or any other character must still give a
  // link the page schema keeps (schemas B-4).
  it("gives a link LANDING_HREF keeps for any value, and the value back when read", async () => {
    const text = fc.string({ minLength: 1, unit: "binary" });
    await fc.assert(
      fc.property(text, text, text, (project, requirement, page) => {
        const toCase = landingHref({
          to: "case",
          project_slug: project,
          case_id: c,
          requirement,
          file: page,
        });
        expect(toCase).toMatch(LANDING_HREF);
        expect(new URL(toCase, "https://x.example").searchParams.get("requirement")).toBe(
          requirement,
        );
        expect(
          landingHref({ to: "page", project_slug: project, case_id: c, page_id: page }),
        ).toMatch(LANDING_HREF);
      }),
    );
    expect(landingHref({ to: "case", project_slug: "p", case_id: c, requirement: "a b~c" })).toBe(
      `/projects/p/cases/${c}?requirement=a%20b%7Ec`,
    );
  });
});
