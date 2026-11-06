import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { entryMemory, installEntryMemory } from "./entry-memory";

describe("an entry's memory", () => {
  it("follows its entry when the entry is replaced, and leaves one value, not two", () => {
    const history = createMemoryHistory({ initialEntries: ["/work"] });
    const uninstall = installEntryMemory(history);
    const memory = entryMemory<string>();
    const keyOf = () => history.location.state.__TSR_key as string;
    history.push("/work?row=1");
    const pushed = keyOf();
    memory.set(pushed, "cursor");
    history.replace("/work?row=2");
    const replaced = keyOf();
    expect(replaced).not.toBe(pushed);
    expect(memory.get(replaced)).toBe("cursor");
    expect(memory.get(pushed)).toBeUndefined();
    // A push makes a new entry, which remembers nothing yet.
    history.push("/work?row=3");
    expect(memory.get(keyOf())).toBeUndefined();
    expect(memory.get(replaced)).toBe("cursor");
    uninstall();
  });
});
