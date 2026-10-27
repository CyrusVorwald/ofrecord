import { describe, expect, it } from "vitest";
import { type Action, heard } from "@/lib/actions";
import { FOLLOW_KEY } from "./follow-button";

describe("⇧S, follow the case", () => {
  it("is a single key, so the single-key switch silences it and the palette still offers it (KB-7)", () => {
    const action: Action = {
      id: "follow-case",
      label: "Unfollow case",
      key: FOLLOW_KEY,
      scope: "page",
      kind: "soft",
      run: () => {},
    };
    expect(heard([action], true)).toEqual([action]);
    expect(heard([action], false)).toEqual([]);
  });
});
