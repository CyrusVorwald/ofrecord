import { describe, expect, it } from "vitest";
import { filedFavourites } from "./follows";

describe("favourites by folder", () => {
  it("lists those at the top, then each folder's in the order its first one comes", () => {
    const f = (id: string, folder: string | null) => ({ id, folder });
    expect(
      filedFavourites([
        f("a", null),
        f("b", "Reviews"),
        f("c", null),
        f("d", "Audit"),
        f("e", "Reviews"),
      ]),
    ).toEqual({
      top: [f("a", null), f("c", null)],
      folders: [
        { name: "Reviews", items: [f("b", "Reviews"), f("e", "Reviews")] },
        { name: "Audit", items: [f("d", "Audit")] },
      ],
    });
  });
});
