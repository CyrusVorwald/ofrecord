import { afterEach, describe, expect, it } from "vitest";
import { session } from "@/testing/stories";
import { openGroups, recall, remember, shownProject } from "./remembered";

const p = (id: string, slug: string) => ({ id, slug });
const purchasing = p("1", "purchasing");
const finance = p("2", "finance");
const archived = p("3", "old");

describe("shownProject", () => {
  it("is the page's Project, an archived one too", () => {
    expect(shownProject([purchasing, finance, archived], [purchasing, finance], "old", "2")).toBe(
      archived,
    );
  });

  it("off a Project's page, is the one last shown while it is open", () => {
    expect(shownProject([purchasing, finance], [purchasing, finance], undefined, "2")).toBe(
      finance,
    );
  });

  it("is the first open one when the last is gone or none was kept", () => {
    expect(shownProject([purchasing, archived], [purchasing], undefined, "3")).toBe(purchasing);
    expect(shownProject([purchasing], [purchasing], undefined, undefined)).toBe(purchasing);
    expect(shownProject([], [], undefined, undefined)).toBeUndefined();
  });
});

describe("recall and remember", () => {
  afterEach(() => localStorage.clear());

  it("keep a value for the reader alone", () => {
    const ada = session();
    expect(recall(ada, "folded")).toBeUndefined();
    remember(ada, "folded", true);
    expect(recall(ada, "folded")).toBe(true);
    const other = { ...ada, actor: { ...ada.actor, id: "someone-else" } };
    expect(recall(other, "folded")).toBeUndefined();
  });

  it("read what does not parse as nothing kept", () => {
    const ada = session();
    localStorage.setItem(`ofrecord.shell.project:${ada.organization.id}:${ada.actor.id}`, "{");
    expect(recall(ada, "project")).toBeUndefined();
  });
});

describe("openGroups", () => {
  it("are the groups the reader left open, else the Project shown alone", () => {
    const ada = session();
    expect(openGroups(ada, [purchasing, finance], [purchasing, finance], "finance")).toEqual([
      finance,
    ]);
    remember(ada, "groups", { "1": true, "2": false });
    expect(openGroups(ada, [purchasing, finance], [purchasing, finance], "finance")).toEqual([
      purchasing,
    ]);
  });
});
