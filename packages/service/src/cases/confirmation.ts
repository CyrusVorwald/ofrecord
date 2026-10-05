/**
 * Confirmation text is composed server-side from the registry template (docs/api-surface.md, Safety
 * tiers): `{field}` reads a variable, and `{difference}` is the engine's `consequence`, what the
 * command does, which the caller passes as the variable of that name. A missing variable drops its
 * space, and a value ending in a stop drops the template's; the value itself is kept as given.
 */
export function confirmationText(
  template: string,
  vars: Record<string, string | number | undefined>,
): string {
  return template
    .replace(/( ?)\{([a-z_]+)\}(\.?)/g, (_m, space: string, name: string, stop: string) => {
      const v = vars[name];
      if (v === undefined || v === "") return stop;
      const s = String(v);
      return `${space}${s}${/[.!?]$/.test(s) ? "" : stop}`;
    })
    .trim();
}
