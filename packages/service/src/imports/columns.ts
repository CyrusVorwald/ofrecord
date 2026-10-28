import { addressPartNames, addressParts } from "@ofrecord/schemas/lists";

/**
 * What a column of an import fills, and which attribute its header names (wave 7, records-lists
 * RL-5a and 6.6): a mapping key is an attribute's key, or `<key>.<part>` for one part of an
 * address, as Attio maps a column to "Name > Full" and HubSpot maps City and State to their own
 * properties. Pure, so its rules are tested without a database.
 */

/** An attribute as matching a header reads it. */
export interface Mappable {
  slug: string;
  name: string;
  type: string;
  archived_at: Date | string | null;
}

type Part = (typeof addressParts)[number];

/** A mapping key's attribute and, for an address, its part. */
export function keyOf(key: string): { slug: string; part: Part | null } {
  const [slug = "", part] = key.split(".");
  return {
    slug,
    part: (addressParts as readonly string[]).includes(part ?? "") ? (part as Part) : null,
  };
}

/** A name as a header and an attribute's are compared: its letters and digits, lowercase. */
export const folded = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A header read as itself and, ending in s, as its singular: "Emails" names Email. */
const readings = (header: string) => {
  const f = folded(header);
  return f.length > 3 && f.endsWith("s") ? [f, f.slice(0, -1)] : [f];
};

/** Common headers for an attribute of a type, folded, as people head a spreadsheet's columns. */
const byType: Record<string, readonly string[]> = {
  email: ["email", "emailaddress", "mail"],
  phone: ["phone", "phonenumber", "tel", "telephone", "mobile", "cell", "cellphone"],
};

/** Common headers for an attribute by its own name, folded: "Type" heads a Kind's column. */
const byName: Record<string, readonly string[]> = {
  kind: ["type", "category"],
  type: ["kind", "category"],
  category: ["type", "kind"],
};

/** Common headers for the attribute that names a record, folded. */
const naming = [
  "name",
  "organization",
  "organisation",
  "company",
  "companyname",
  "organizationname",
  "organisationname",
  "fullname",
  "legalname",
];

/** Common headers for each part of an address, folded. */
const byPart: Record<Part, readonly string[]> = {
  line1: ["street", "address", "streetaddress", "addressline1", "address1"],
  line2: ["addressline2", "address2", "suite", "unit", "apartment"],
  city: ["city", "town"],
  region: ["state", "province", "region", "county", "stateorregion"],
  postal_code: ["zip", "zipcode", "postcode", "postalcode", "postal"],
  country: ["country", "countryorregion"],
};

/** One key a header may name, with the headers that name it exactly and by a common name. */
interface Candidate {
  key: string;
  exact: readonly string[];
  common: readonly string[];
}

/** Every key the attributes offer, each with the headers that name it. */
function candidates(attributes: readonly Mappable[], namingSlug: string | null): Candidate[] {
  return attributes
    .filter((a) => !a.archived_at)
    .flatMap((a): Candidate[] => {
      if (a.type === "location")
        return addressParts.map((part) => ({
          key: `${a.slug}.${part}`,
          exact: [folded(`${a.name} ${addressPartNames[part]}`), folded(`${a.name} ${part}`)],
          common: [folded(addressPartNames[part]), ...byPart[part]],
        }));
      return [
        {
          key: a.slug,
          exact: [folded(a.name), folded(a.slug)],
          common: [
            ...(byType[a.type] ?? []),
            ...(byName[folded(a.name)] ?? []),
            ...(a.slug === namingSlug ? naming : []),
          ],
        },
      ];
    });
}

/**
 * Each column matched to what its header names, each key once: first the headers spelled as an
 * attribute's name or key, then those that use a common name for it ("E-mail", "Phone number",
 * "Organization name", "Type", "City"), then any other header ending in "name" for the attribute
 * that names a record ("Vendor name"). An earlier pass never loses its match to a later one.
 */
export function autoMap(
  header: readonly string[],
  attributes: readonly Mappable[],
  namingSlug: string | null,
): (string | null)[] {
  const offered = candidates(attributes, namingSlug);
  const mapping: (string | null)[] = header.map(() => null);
  const taken = new Set<string>();
  const pass = (names: (c: Candidate, header: string) => boolean) =>
    header.forEach((name, n) => {
      if (mapping[n] !== null) return;
      const found = offered.find((c) => !taken.has(c.key) && names(c, name));
      if (!found) return;
      taken.add(found.key);
      mapping[n] = found.key;
    });
  pass((c, name) => readings(name).some((r) => c.exact.includes(r)));
  pass((c, name) => readings(name).some((r) => c.common.includes(r)));
  pass((c, name) => c.key === namingSlug && folded(name).endsWith("name"));
  return mapping;
}

/** The parts a column may fill of an attribute, `<key>.<part>` and each one's name; none but an address's. */
export const partsOf = (a: Mappable) =>
  a.type === "location"
    ? addressParts.map((part) => ({ key: `${a.slug}.${part}`, name: addressPartNames[part] }))
    : [];
