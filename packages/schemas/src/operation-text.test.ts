import { describe, expect, it } from "vitest";
import { operationTitle, sensitiveText } from "./operation-text.ts";

describe("operation text", () => {
  it("titles an operation by its name's words", () => {
    expect(operationTitle("list-cases")).toBe("List cases");
    expect(operationTitle("whoami")).toBe("Whoami");
  });

  it("says each reason an operation is sensitive, in its own sentence", () => {
    expect(sensitiveText(["outside", "access"])).toBe(
      "It reaches someone outside the organization. It changes who can do what.",
    );
  });
});
