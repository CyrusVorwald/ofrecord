/**
 * The built-in Party Object (docs/data-model.md): its slug and its Kind choice, named once, so the
 * modules that find a Party or read its Kind match what bootstrap made.
 */
export const PARTY = {
  slug: "party",
  kind: { slug: "kind", person: "person", organization: "organization" },
} as const;

/** The Kind choice's options, each id from `PARTY`, never made from its label. */
export const partyKindOptions = [
  { id: PARTY.kind.person, label: "Person" },
  { id: PARTY.kind.organization, label: "Organization" },
];
