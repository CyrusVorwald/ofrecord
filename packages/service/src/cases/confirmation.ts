/**
 * Confirmation text is composed server-side from the registry template (docs/api-surface.md, Safety
 * tiers): `{field}` reads a variable, and `{difference}` is the engine's `consequence`, what the
 * command does, which the caller passes as the variable of that name.
 */
export function confirmationText(
  template: string | undefined,
  vars: Record<string, string | number | undefined>,
): string {
  if (!template) return "";
  const text = template.replace(/\{([a-z_]+)\}/g, (_m, name: string) => {
    const v = vars[name];
    return v === undefined ? "" : String(v);
  });
  // A typed reason may end with its own full stop, which the template's stop would double.
  return text
    .replace(/\s+/g, " ")
    .replace(/([.!?])\.(?=\s|$)/g, "$1")
    .trim();
}
