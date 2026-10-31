import { describe, expect, it } from "vitest";
import { operationTitle, operationWords, sensitiveText } from "./operation-text.ts";

describe("operation text", () => {
  it("writes an operation's name as its words, lowercase", () => {
    expect(operationWords("set-fact")).toBe("set fact");
    expect(operationWords("whoami")).toBe("whoami");
  });

  it("titles an operation by its name's words", () => {
    expect(operationTitle("list-cases")).toBe("List cases");
    expect(operationTitle("whoami")).toBe("Whoami");
  });

  it("titles an operation in a person's words where its name holds an internal word", () => {
    expect(operationTitle("claim-assignment")).toBe("Assign to me");
    expect(operationTitle("add-requirement")).toBe("Add step");
    expect(operationTitle("list-requirements")).toBe("List steps");
  });

  it("says each reason an operation is sensitive, in its own sentence", () => {
    expect(sensitiveText(["outside", "access"])).toBe(
      "It reaches someone outside the organization. It changes who can do what.",
    );
  });
});
