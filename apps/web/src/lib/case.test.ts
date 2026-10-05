import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { caseDetail, json } from "../testing/fixtures";
import { caseOptions, validateCaseSearch, writeCaseDetail } from "./case";
import { keys } from "./keys";

const projectId = "0190a000-0000-7000-8000-0000000000aa";
const caseId = "0190a000-0000-7000-8000-000000000001";

afterEach(() => {
  vi.unstubAllGlobals();
});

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
    expect(validateCaseSearch({ tab: "nothing", requirement: "legal" })).toEqual({
      requirement: "legal",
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

  it("reads the case's form without a requirement, and drops the requirement under it", () => {
    expect(validateCaseSearch({ act: "add" })).toEqual({ act: "add" });
    expect(validateCaseSearch({ requirement: "budget", act: "add" })).toEqual({ act: "add" });
  });

  it("drops a form it cannot read, and a requirement's form without its requirement", () => {
    expect(validateCaseSearch({ requirement: "budget", act: "close" })).toEqual({
      requirement: "budget",
    });
    expect(validateCaseSearch({ requirement: "budget", act: "approve" })).toEqual({
      requirement: "budget",
    });
    expect(validateCaseSearch({ act: "reassign" })).toEqual({});
    expect(validateCaseSearch({ requirement: "", act: "remove" })).toEqual({});
    expect(validateCaseSearch({ act: ["add"] })).toEqual({});
  });
});
