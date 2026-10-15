import { describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { translateDatabaseError } from "./context.ts";

describe("database errors a request caused", () => {
  it("answer a value the column cannot read, or an instant outside the range it holds, as not valid", () => {
    for (const code of ["22P02", "22008", "22021", "22P05"]) {
      const wrapped = { message: "Failed query", cause: { code } };
      expect(isServiceError(translateDatabaseError(wrapped), "invalid"), code).toBe(true);
    }
    const other = { code: "40001" };
    expect(translateDatabaseError(other)).toBe(other);
  });

  it("answer a wait the pool's limits cut short as busy, to try again (503)", () => {
    for (const code of ["55P03", "57014", "25P03"]) {
      const wrapped = { message: "Failed query", cause: { code } };
      expect(isServiceError(translateDatabaseError(wrapped), "unavailable"), code).toBe(true);
    }
    const noClient = new Error("timeout exceeded when trying to connect");
    expect(isServiceError(translateDatabaseError(noClient), "unavailable")).toBe(true);
  });
});
