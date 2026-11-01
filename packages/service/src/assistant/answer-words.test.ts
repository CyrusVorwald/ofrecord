import { describe, expect, it } from "vitest";
import { plainAnswer } from "./answer-words.ts";

const id = "0190a000-0000-7000-8000-0000000000aa";

describe("an answer as a person reads it (clarity review, assistant)", () => {
  it("names no tool and no id, an operation's name read as its title's words", () => {
    expect(
      plainAnswer(
        `I used \`get-rendition\` on the quote (id ${id}) and list-cases found Case 4, ID: \`${id}\`.`,
        [],
      ).text,
    ).toBe("I used get rendition on the quote and list cases found Case 4.");
    // A one-word name is a word in prose, a name only as code; an id in a link's path stays.
    expect(plainAnswer("Decide once the quote is in. Then `decide`.", []).text).toBe(
      "Decide once the quote is in. Then decide.",
    );
    expect(plainAnswer(`Open /cases/${id} to see it.`, []).text).toBe(
      `Open /cases/${id} to see it.`,
    );
    expect(plainAnswer("attach-lead adds it.", []).text).toBe("add a lead to a case adds it.");
  });

  it("keeps each citation on the words it cites, and drops one left citing nothing", () => {
    const text = `Read ${id} first. The quote names Northwind.`;
    const at = text.indexOf("Northwind");
    const out = plainAnswer(text, [
      { start: at, end: at + 9, sourceIds: ["a"] },
      { start: 5, end: 5 + id.length, sourceIds: ["b"] },
    ]);
    expect(out.text).toBe("Read first. The quote names Northwind.");
    expect(out.citations).toHaveLength(1);
    const [c] = out.citations;
    expect(out.text.slice(c?.start, c?.end)).toBe("Northwind");
    expect(c?.sourceIds).toEqual(["a"]);
  });
});
