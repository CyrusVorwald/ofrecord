import { describe, expect, it } from "vitest";
import {
  checkSentenceSamples,
  definitionChangeSamples,
  findingSamples,
  noticeSamples,
  refusalSamples,
  runSamples,
} from "./fixtures/samples.ts";

describe("the writing samples", () => {
  it("give every factory and sentence function at least one sample", () => {
    const registries = {
      checkSentenceSamples,
      definitionChangeSamples,
      findingSamples,
      noticeSamples,
      refusalSamples,
    };
    const empty = Object.entries(registries).flatMap(([registry, samples]) =>
      Object.entries(samples).flatMap(([key, list]) =>
        list.length === 0 ? [`${registry}.${key}`] : [],
      ),
    );
    expect(empty).toEqual([]);
    expect(runSamples.length).toBeGreaterThan(0);
  });
});
