/**
 * What self-serve sign-up judges of an address and a name (DECISIONS.md, Self-serve sign-up for
 * the commercial cloud profile): pure, so the service and its tests read one rule.
 */

/** The domain of an address, lowercased, or null when it has none. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return domain.includes(".") ? domain : null;
}

/**
 * The common throwaway mail services, whose addresses take any sign-up and are read by anyone:
 * refused, as the owner decided (21 October). A short list of the services most used to sign up
 * in bulk; a deployment that meets others adds them here.
 */
const throwaway = new Set([
  "10minutemail.com",
  "dispostable.com",
  "emailondeck.com",
  "fakeinbox.com",
  "getnada.com",
  "guerrillamail.com",
  "guerrillamail.net",
  "maildrop.cc",
  "mailinator.com",
  "mailnesia.com",
  "mintemail.com",
  "mohmal.com",
  "sharklasers.com",
  "spamgourmet.com",
  "temp-mail.org",
  "tempmail.com",
  "tempmailo.com",
  "throwawaymail.com",
  "trashmail.com",
  "yopmail.com",
]);

/** An address at a throwaway mail service, or at one of its subdomains. */
export function isThrowawayAddress(email: string): boolean {
  const domain = emailDomain(email);
  if (!domain) return false;
  const parts = domain.split(".");
  return parts.some((_, i) => throwaway.has(parts.slice(i).join(".")));
}

/**
 * The public mailbox services, where everyone has an address: a sign-up limit per email domain
 * would stop everyone at once, so the limit per person stands for them instead.
 */
const publicMailboxes = new Set([
  "aol.com",
  "fastmail.com",
  "gmail.com",
  "gmx.com",
  "googlemail.com",
  "hey.com",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "mail.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "proton.me",
  "protonmail.com",
  "yahoo.com",
  "zoho.com",
]);

/** An address at a public mailbox service. */
export function isPublicMailbox(email: string): boolean {
  const domain = emailDomain(email);
  return domain !== null && publicMailboxes.has(domain);
}

/** The longest slug an Organization's name gives, so its sign-in address stays short. */
const SLUG_LENGTH = 40;

/**
 * The slug an Organization's name gives (lowercase letters, digits, and dashes, opening with a
 * letter), as Linear and Attio make a workspace's address from its name: "Ferncliff Trust" gives
 * "ferncliff-trust". A name with no letter to open with gives "organization".
 */
export function organizationSlugFrom(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, SLUG_LENGTH)
    .replace(/-+$/, "");
  return slug || "organization";
}
