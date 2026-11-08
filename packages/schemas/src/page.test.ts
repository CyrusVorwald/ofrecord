import { describe, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import type { PageDocument } from "./page.ts";
import type { PageDoc } from "./page-text.ts";

// Two owners of one shape, held equal both ways (schemas B-9): the zod schema the API parses with,
// and the plain PageDoc page-text.ts reads without zod.
describe("a page's document", () => {
  it("parses to the plain PageDoc, and PageDoc is what it parses", () => {
    expectTypeOf<z.output<typeof PageDocument>>().toEqualTypeOf<PageDoc>();
    expectTypeOf<z.input<typeof PageDocument>>().toEqualTypeOf<PageDoc>();
  });
});
