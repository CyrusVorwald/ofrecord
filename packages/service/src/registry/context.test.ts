import { CommitOutcomeUnknown } from "@ofrecord/db";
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
    // 40P01, a deadlock Postgres broke by rolling this side back, the writers' lock order's net.
    for (const code of ["55P03", "57014", "25P03", "40P01"]) {
      const wrapped = { message: "Failed query", cause: { code } };
      expect(isServiceError(translateDatabaseError(wrapped), "unavailable"), code).toBe(true);
    }
    const noClient = new Error("timeout exceeded when trying to connect");
    expect(isServiceError(translateDatabaseError(noClient), "unavailable")).toBe(true);
  });

  it("answer a session the server ended before COMMIT as busy, and one ended during COMMIT as a fault", () => {
    for (const code of ["57P01", "57P02"]) {
      const wrapped = { message: "Failed query", cause: { code } };
      expect(isServiceError(translateDatabaseError(wrapped), "unavailable"), code).toBe(true);
    }
    const unknown = new CommitOutcomeUnknown({ code: "57P01" });
    expect(translateDatabaseError(unknown)).toBe(unknown);
  });
});
