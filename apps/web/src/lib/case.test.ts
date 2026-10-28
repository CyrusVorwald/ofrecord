import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { caseDetail, CASE_ID as caseId, json, PROJECT_ID as projectId } from "../testing/fixtures";
import { caseOptions, previewFor, submitting, validateCaseSearch, writeCaseDetail } from "./case";
import { keys } from "./keys";

describe("writing a case the server answered", () => {
  it("never replaces a newer cached case with an older answer", async () => {
    const queryClient = new QueryClient();
    const newer = caseDetail({ version: 8 });
    queryClient.setQueryData(keys.caseDetail(caseId), newer);
    await writeCaseDetail(queryClient, caseDetail({ version: 7 }));
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toBe(newer);
    await writeCaseDetail(queryClient, caseDetail({ version: 9 }));
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(caseDetail({ version: 9 }));
    // An answer as new as the cache replaces it: a read again corrects it.
    const same = caseDetail({ version: 9, title: "Corrected" });
    await writeCaseDetail(queryClient, same);
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(same);
  });

  it("cancels a read in flight, so its older answer cannot land after", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(keys.caseDetail(caseId), caseDetail({ version: 3 }));
    let respond: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (respond = resolve))),
    );
    const reading = queryClient.fetchQuery({ ...caseOptions(projectId, caseId), staleTime: 0 });
    await writeCaseDetail(queryClient, caseDetail({ version: 5 }));
    respond(json(200, caseDetail({ version: 4 })));
    await reading.catch(() => undefined);
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(caseDetail({ version: 5 }));
  });
});

describe("the case page's search", () => {
  it.each(["evidence", "history"])("reads the %s tab, a requirement, and a file", (tab) => {
    expect(validateCaseSearch({ tab, requirement: "budget", file: "e1" })).toEqual({
      tab,
      requirement: "budget",
      file: "e1",
    });
  });

  it("falls back to each field's absence on a value it cannot read", () => {
    expect(validateCaseSearch({ tab: "requirements", requirement: "", file: "" })).toEqual({});
    expect(validateCaseSearch({ tab: 3, requirement: ["budget"], file: 7 })).toEqual({});
    expect(validateCaseSearch({ via: "email" })).toEqual({});
    expect(validateCaseSearch({ via: "slack" })).toEqual({ via: "slack" });
    expect(validateCaseSearch({ via: "teams" })).toEqual({ via: "teams" });
    expect(validateCaseSearch({ tab: "nothing", requirement: "legal" })).toEqual({
      requirement: "legal",
    });
  });

  it("reads the reader's Draft on the requirement open, and drops one with no requirement", () => {
    expect(validateCaseSearch({ requirement: "approval", draft: "d1" })).toEqual({
      requirement: "approval",
      draft: "d1",
    });
    expect(validateCaseSearch({ draft: "d1" })).toEqual({});
    expect(validateCaseSearch({ requirement: "approval", draft: "" })).toEqual({
      requirement: "approval",
    });
  });

  it.each(["reassign", "waive", "reopen", "remove"])(
    "reads the %s form on a requirement",
    (act) => {
      expect(validateCaseSearch({ requirement: "budget", act })).toEqual({
        requirement: "budget",
        act,
      });
    },
  );

  it.each(["add", "close", "migrate", "reopen-case"])(
    "reads the case's %s form with or without a requirement, and keeps the requirement under it",
    (act) => {
      expect(validateCaseSearch({ act })).toEqual({ act });
      // The page under the form stays as it was (review S2).
      expect(validateCaseSearch({ requirement: "budget", act })).toEqual({
        requirement: "budget",
        act,
      });
    },
  );

  it("drops a form it cannot read, and a requirement's form without its requirement", () => {
    expect(validateCaseSearch({ requirement: "budget", act: "approve" })).toEqual({
      requirement: "budget",
    });
    expect(validateCaseSearch({ act: "reassign" })).toEqual({});
    expect(validateCaseSearch({ requirement: "", act: "remove" })).toEqual({});
    expect(validateCaseSearch({ act: ["add"] })).toEqual({});
  });
});

describe("a tier 4 confirmation", () => {
  it("is the dry run only while it was asked for exactly the body a press sends", () => {
    const preview = { data: "Sentinel confirmation." };
    const body = {
      outcome: "Submit",
      check_overrides: [{ check_run_id: "r", reason_kind: "other" }],
    };
    expect(previewFor(preview, null, body)).toBeUndefined();
    expect(previewFor(preview, structuredClone(body), body)).toBe(preview);
    expect(previewFor(preview, { ...body, rationale: "Typed since." }, body)).toBeUndefined();
    expect(previewFor(preview, { outcome: "Submit" }, body)).toBeUndefined();
  });
});

describe("the requirements a reader submits to", () => {
  it("are the submissions waiting on the reader", () => {
    const detail = caseDetail();
    const kinds = ["submission", "review", "submission"] as const;
    const requirements = kinds.map((kind, i) => ({ id: `r${i}`, kind }));
    const evaluation = { ...detail.evaluation, requirements, waitingOnYou: ["r0", "r1"] };
    expect(submitting({ ...detail, evaluation } as never)).toEqual(["r0"]);
  });
});
