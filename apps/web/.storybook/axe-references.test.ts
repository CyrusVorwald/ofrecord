import { afterEach, describe, expect, it } from "vitest";
import { refuseBrokenReferences } from "./axe-references";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the stories' id-reference check", () => {
  it("the shared after-each check refuses a broken aria-labelledby reference", async () => {
    document.body.innerHTML = `<main><button type="button" aria-labelledby="gone">Send</button></main>`;
    await expect(refuseBrokenReferences(document.body)).rejects.toThrow(/aria-labelledby/);
  });

  it("refuses a broken aria-describedby reference", async () => {
    document.body.innerHTML = `<main><input aria-label="Reason" aria-describedby="nowhere" /></main>`;
    await expect(refuseBrokenReferences(document.body)).rejects.toThrow(/aria-describedby/);
  });

  it("passes references that name elements on the page", async () => {
    document.body.innerHTML = `<main><p id="why">Why</p><input aria-label="Reason" aria-describedby="why" /></main>`;
    await expect(refuseBrokenReferences(document.body)).resolves.toBeUndefined();
  });
});
