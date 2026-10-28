import { RECORD_ID_KEY } from "@ofrecord/schemas/contracts/imports";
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

/** A mapping key's attribute and, for an address, its part; `@id`, the records' ids, has neither. */
export function keyOf(key: string): { slug: string; part: Part | null } {
  if (key === RECORD_ID_KEY) return { slug: RECORD_ID_KEY, part: null };
  const [slug = "", part] = key.split(".");
  return {
    slug,
    part: (addressParts as readonly string[]).includes(part ?? "") ? (part as Part) : null,
  };
}

/**
 * A name as a header and an attribute's are compared: its letters and digits in any script,
 * lowercase, accents set apart and dropped, so "Téléphone" is "telephone" and "Телефон" keeps its
 * letters (review N1).
 */
export const folded = (name: string) =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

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

/**
 * Common headers for the attribute that names a record, folded: only those that are a whole name,
 * never "First name" or "Last name" (review S3).
 */
const naming = [
  "name",
  "fullname",
  "organization",
  "organisation",
  "organizationname",
  "organisationname",
  "company",
  "companyname",
  "legalname",
];

/** Headers of a list's own ids, as its export writes them and HubSpot's and Attio's do. */
const recordIds = ["recordid", "record_id", "id"].map(folded);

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

/** The object's names, for "<object> name": "Party name", "Parties name", "Vendor name". */
export interface ObjectNames {
  one: string;
  many: string;
}

/** Every key the attributes offer, each with the headers that name it, the records' ids first. */
function candidates(
  attributes: readonly Mappable[],
  namingSlug: string | null,
  object: ObjectNames | null,
): Candidate[] {
  const ownName = object ? [folded(`${object.one} name`), folded(`${object.many} name`)] : [];
  const ids: Candidate = { key: RECORD_ID_KEY, exact: recordIds, common: [] };
  return [
    ids,
    ...attributes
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
              ...(a.slug === namingSlug ? [...naming, ...ownName] : []),
            ],
          },
        ];
      }),
  ];
}

/**
 * Each column matched to what its header names, each key once: first the headers spelled as an
 * attribute's name or key ("Record ID" the records' ids), then those that use a common name for it
 * ("E-mail", "Phone number", "Organization name", "Party name", "Type", "City"). An earlier pass
 * never loses its match to a later one, and a header with no letters or digits matches nothing.
 */
export function autoMap(
  header: readonly string[],
  attributes: readonly Mappable[],
  namingSlug: string | null,
  object: ObjectNames | null = null,
): (string | null)[] {
  const offered = candidates(attributes, namingSlug, object);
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
  const read = (name: string) => readings(name).filter((r) => r !== "");
  pass((c, name) => read(name).some((r) => c.exact.includes(r)));
  pass((c, name) => read(name).some((r) => c.common.includes(r)));
  return mapping;
}

/** The parts a column may fill of an attribute, `<key>.<part>` and each one's name; none but an address's. */
export const partsOf = (a: Mappable) =>
  a.type === "location"
    ? addressParts.map((part) => ({ key: `${a.slug}.${part}`, name: addressPartNames[part] }))
    : [];
