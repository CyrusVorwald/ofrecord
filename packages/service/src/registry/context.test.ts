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

  it("answer the database's refusal of a write the session may not make as not permitted, and any other 42501 as a fault (owner, 2026-11-07)", () => {
    for (const routine of ["ExecWithCheckOptions", "exec_stmt_raise"]) {
      const wrapped = { message: "Failed query", cause: { code: "42501", routine } };
      expect(isServiceError(translateDatabaseError(wrapped), "not_permitted"), routine).toBe(true);
    }
    for (const routine of ["aclcheck_error", "set_config_option_ext", undefined]) {
      const fault = { message: "Failed query", cause: { code: "42501", routine } };
      expect(translateDatabaseError(fault), routine).toBe(fault);
    }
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
