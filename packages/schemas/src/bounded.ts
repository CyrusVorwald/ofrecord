import { z } from "zod";
import { NESTING_MAX, VALUES_MAX } from "./limits.ts";

/**
 * A map with at most `max` keys (runtime R5-1). zod's `maxSize` counts the keys only after it has
 * read every value, so a map of a million keys costs a million parses and as many problems; this
 * counts them first and refuses with one. The input type stays the map's, and the API's document
 * says `maxProperties`.
 */
export function boundedRecord<K extends z.core.$ZodRecordKey, V extends z.core.SomeType>(
  key: K,
  value: V,
  max: number,
  params?: string | z.core.$ZodRecordParams,
  message = `Enter at most ${max} values.`,
) {
  const record = z.record(key, value, params);
  return z
    .preprocess((input: z.input<typeof record>, ctx) => {
      if (
        typeof input === "object" &&
        input !== null &&
        !Array.isArray(input) &&
        Object.keys(input).length > max
      ) {
        ctx.addIssue({
          code: "too_big",
          origin: "object",
          maximum: max,
          inclusive: true,
          input,
          message,
        });
        return z.NEVER;
      }
      return input;
    }, record)
    .meta({ maxProperties: max });
}

/** Free-form values by name, at most `VALUES_MAX`: a Record's values, an Attribute's settings. */
export const valuesByName = () => boundedRecord(z.string(), z.unknown(), VALUES_MAX);

/** Whether `value`'s arrays and objects nest more than `max` deep, counted without recursion. */
export function nestedPast(value: unknown, max: number): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [unknown, number];
    if (typeof node !== "object" || node === null) continue;
    if (depth >= max) return true;
    for (const child of Array.isArray(node) ? node : Object.values(node))
      if (typeof child === "object" && child !== null) stack.push([child, depth + 1]);
  }
  return false;
}

/**
 * A recursive schema whose input may nest at most `max` deep (runtime R5-1): zod parses a
 * recursive schema by recursion, so a body a few thousand levels deep overflows the stack and the
 * request answers 500. This counts the depth first, without recursion, and refuses with one problem.
 * Each level counts its own subtree again, so a deep input stops at the first level, and a legal one
 * costs more with its depth: about a third more on a 4 MB definition 30 levels deep (1.8 s against
 * 1.4 s), which a definition that large already costs. A whole body is limited too, once, in the
 * registry (`BODY_NESTING_MAX`).
 */
export function boundedDepth<T extends z.core.SomeType>(
  schema: T,
  max = NESTING_MAX,
  message = `This nests too deeply: at most ${max} levels.`,
) {
  return z.preprocess((input: z.input<T>, ctx) => {
    if (nestedPast(input, max)) {
      ctx.addIssue({ code: "custom", input, message });
      return z.NEVER;
    }
    return input;
  }, schema);
}
