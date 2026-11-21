import type { Harness } from "./harness.ts";

/**
 * Sets an Object's Attribute to show `places` decimal places, or clears the setting for null, as
 * the Admin, keeping the rest of its settings, since update-attribute replaces them whole.
 * Returns the Attribute's id.
 */
export async function setDecimalPlaces(
  h: Harness,
  objectId: string,
  slug: string,
  places: number | null,
): Promise<string> {
  const listed = await h.run<{
    items: { id: string; slug: string; config: Record<string, unknown> }[];
  }>("list-attribute-definitions", "admin", { object_id: objectId });
  const a = listed.items.find((x) => x.slug === slug);
  if (!a) throw new Error(`No attribute ${slug}.`);
  const { decimal_places: _, ...rest } = a.config;
  await h.run("update-attribute", "admin", {
    attribute_id: a.id,
    config: places === null ? rest : { ...rest, decimal_places: places },
  });
  return a.id;
}
