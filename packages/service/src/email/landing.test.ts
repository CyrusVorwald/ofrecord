import { describe, expect, it } from "vitest";
import { withoutMissing } from "./landing.ts";

describe("withoutMissing", () => {
  const missing = ["The quote is missing.", "2 more justifications are missing."];

  it("drops the missing sentences and the space that joined them", () => {
    expect(
      withoutMissing(
        `Anyone with Finance can decide. ${missing.join(" ")} It is due on 3 May 2026.`,
        missing,
      ),
    ).toBe("Anyone with Finance can decide. It is due on 3 May 2026.");
    expect(withoutMissing(`Anyone with Finance can decide. ${missing.join(" ")}`, missing)).toBe(
      "Anyone with Finance can decide.",
    );
    expect(withoutMissing(`${missing.join(" ")} It is due on 3 May 2026.`, missing)).toBe(
      "It is due on 3 May 2026.",
    );
    expect(withoutMissing(missing.join(" "), missing)).toBe("");
  });

  it("collapses the spaces left behind and any doubled in the explanation, and trims", () => {
    expect(
      withoutMissing(
        `  Anyone with Finance  can decide.  ${missing[0]}   It is due on 3 May 2026. ${missing[1]} `,
        missing,
      ),
    ).toBe("Anyone with Finance can decide. It is due on 3 May 2026.");
    expect(withoutMissing("Anyone with Finance  can decide. ", [])).toBe(
      "Anyone with Finance can decide.",
    );
  });

  it("leaves an explanation with nothing missing, or without those sentences, as it is", () => {
    expect(withoutMissing("Anyone with Finance can decide.", [])).toBe(
      "Anyone with Finance can decide.",
    );
    expect(withoutMissing("Anyone with Finance can decide.", missing)).toBe(
      "Anyone with Finance can decide.",
    );
  });
});
