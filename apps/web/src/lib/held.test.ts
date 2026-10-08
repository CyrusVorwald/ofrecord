import type { HeldCheck, Refusal } from "@ofrecord/schemas";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { renderHook } from "../testing/render-hook";
import { ApiError } from "./api";
import { confirmsByShowing, useHeldSubmit } from "./held";

const heldCheck = (n: number): HeldCheck => ({
  check_run_id: `run-${n}`,
  check_id: `check-${n}`,
  check_name: `Check ${n}`,
  requirement_id: null,
  requirement_name: null,
  result: "concern",
  ask_id: null,
  sentence: `Sentinel concern ${n}.`,
  prompt: "Sentinel prompt.",
});
const refused = (code: Refusal["code"], details: object = {}) =>
  new ApiError(422, {
    error: { code: "refused", message: `Sentinel ${code}.`, request_id: null },
    refusal: { code, message: `Sentinel ${code}.` },
    ...details,
  });
const held = (...checks: HeldCheck[]) => refused("check-held", { checks });

function hook(error: unknown, options: Parameters<typeof useHeldSubmit>[1] = {}) {
  return renderHook((e: unknown) => useHeldSubmit(e, options), error);
}

describe("useHeldSubmit", () => {
  it("keeps the held checks of the last hold through later answers, and a stale submit clears them", () => {
    const { result, rerender } = hook(null);
    expect(result.current.held).toEqual([]);
    rerender(held(heldCheck(1), heldCheck(2)));
    expect(result.current.held.map((h) => h.check_id)).toEqual(["check-1", "check-2"]);
    // A network failure, or a send in flight, keeps them.
    rerender(new ApiError(0, { error: { code: "network", message: "Gone.", request_id: null } }));
    rerender(null);
    expect(result.current.held).toHaveLength(2);
    rerender(refused("check-stale"));
    expect(result.current.held).toEqual([]);
  });

  it("sends a reason for each check with a kind, by the runs of the latest hold, the text when written", () => {
    const { result, rerender } = hook(held(heldCheck(1), heldCheck(2)));
    expect(result.current.extra()).toEqual({});
    expect(result.current.overriding).toBe(false);
    act(() => result.current.setReason("check-1", { kind: "other" }));
    act(() => result.current.setReason("check-1", { text: "Trades as Acme." }));
    act(() => result.current.setReason("check-2", { text: "No kind yet." }));
    expect(result.current.extra()).toEqual({
      check_overrides: [{ check_run_id: "run-1", reason_kind: "other", reason: "Trades as Acme." }],
    });
    // A stale submit, then a new hold with new runs: the reasons follow their checks.
    rerender(refused("check-stale"));
    rerender(held({ ...heldCheck(1), check_run_id: "run-9" }));
    expect(result.current.extra()).toEqual({
      check_overrides: [{ check_run_id: "run-9", reason_kind: "other", reason: "Trades as Acme." }],
    });
    act(() => result.current.setReason("check-1", { kind: "fix_later", text: "  " }));
    expect(result.current.extra().check_overrides).toEqual([
      { check_run_id: "run-9", reason_kind: "fix_later" },
    ]);
  });

  it("gives the reasons only to the outcome that submits", () => {
    const { result } = hook(held(heldCheck(1)), { satisfying: "Submit" });
    act(() => result.current.setReason("check-1", { kind: "check_wrong" }));
    expect(result.current.extra("Submit").check_overrides).toHaveLength(1);
    expect(result.current.extra("Return")).toEqual({});
  });

  it("keeps only the held checks that still hold", () => {
    const { result } = hook(held(heldCheck(1), heldCheck(2)), {
      holds: (h) => h.check_id !== "check-1",
    });
    act(() => result.current.setReason("check-1", { kind: "fix_later" }));
    expect(result.current.held.map((h) => h.check_id)).toEqual(["check-2"]);
    expect(result.current.extra()).toEqual({});
  });

  it("puts a problem at a reason's text by the run in the body sent, until that reason is edited", () => {
    const { result } = hook(held(heldCheck(1), heldCheck(2)));
    act(() => result.current.setReason("check-2", { kind: "other" }));
    const sent = result.current.extra();
    const invalid = new ApiError(400, {
      error: { code: "invalid", message: "Sentinel invalid.", request_id: null },
      issues: [
        { path: ["check_overrides", 0, "reason"], message: "Enter a reason." },
        { path: ["check_overrides", 0, "reason_kind"], message: "Sentinel kind." },
        { path: ["intake_values", "vendor"], message: "Sentinel vendor." },
      ],
    });
    // A kind chosen since for the first check moves it to index 0 now, but not in the body sent.
    act(() => result.current.setReason("check-1", { kind: "fix_later" }));
    expect(result.current.problemsOf([null, null], [invalid, sent])).toEqual({
      "run-2": "Enter a reason.",
    });
    expect(result.current.runOf(invalid.issues?.[1] as never, sent)).toBeUndefined();
    act(() => result.current.setReason("check-2", { text: "Now." }));
    expect(result.current.problemsOf([invalid, sent])).toEqual({});
  });
});

describe("a held submit's confirmation", () => {
  it("confirms by showing on a review or approval, or on the outcome that carries reasons", () => {
    const { result } = hook(held(heldCheck(1)), { satisfying: "Submit" });
    expect(confirmsByShowing("review", result.current, "Return")).toBe(true);
    expect(confirmsByShowing("approval", result.current)).toBe(true);
    expect(confirmsByShowing("submission", result.current, "Submit")).toBe(false);
    act(() => result.current.setReason("check-1", { kind: "check_wrong" }));
    expect(confirmsByShowing("submission", result.current, "Submit")).toBe(true);
    expect(confirmsByShowing("submission", result.current, "Return")).toBe(false);
  });
});
