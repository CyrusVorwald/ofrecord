import { NOTHING_ELSE_CHANGES } from "@ofrecord/engine";
import type { Difference } from "@ofrecord/schemas";

/**
 * Confirmation text is composed server-side from the registry template and the command's
 * difference (docs/api-surface.md, Safety tiers). `{field}` reads a variable, `{difference}` the
 * preview's sentences.
 */
export function confirmationText(
  template: string | undefined,
  vars: Record<string, string | number | undefined>,
  difference?: Difference,
): string {
  if (!template) return "";
  const text = template.replace(/\{([a-z_]+)\}/g, (_m, name: string) => {
    if (name === "difference") {
      return difference?.sentences.length ? difference.sentences.join(" ") : NOTHING_ELSE_CHANGES;
    }
    const v = vars[name];
    return v === undefined ? "" : String(v);
  });
  // A typed reason may end with its own full stop, which the template's stop would double.
  return text
    .replace(/\s+/g, " ")
    .replace(/([.!?])\.(?=\s|$)/g, "$1")
    .trim();
}
