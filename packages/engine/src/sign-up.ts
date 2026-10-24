/**
 * What self-serve sign-up judges of an address and a name (DECISIONS.md, Self-serve sign-up for
 * the commercial cloud profile): pure, so the service and its tests read one rule.
 */
import { freeMailDomainList } from "./free-mail-domains.gen.ts";
import { throwawayDomainList } from "./throwaway-domains.gen.ts";

/** The domain of an address, lowercased, a trailing dot dropped, or null when it has none. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  return domain.includes(".") ? domain : null;
}

/**
 * The throwaway mail services, whose addresses take any sign-up and are read by anyone, refused as
 * the owner decided (21 October): the community's maintained list, vendored
 * (`pnpm refresh:throwaway-domains`), and a deployment's own additions.
 */
const throwaway = new Set(throwawayDomainList.split("\n"));

/** An address at a throwaway mail service, or at one of its subdomains; `more` adds a deployment's own. */
export function isThrowawayAddress(email: string, more: readonly string[] = []): boolean {
  const domain = emailDomain(email);
  return domain !== null && under(domain, throwaway, more);
}

/**
 * The mailbox an address reaches, as a sign-up limit counts it: lowercased, a `+tag` dropped, and a
 * Gmail address's dots dropped, Googlemail read as Gmail, since each of those reaches one inbox.
 */
export function mailboxOf(email: string): string | null {
  const domain = emailDomain(email);
  if (!domain) return null;
  const local = email.slice(0, email.lastIndexOf("@")).trim().toLowerCase().replace(/\+.*$/, "");
  const gmail = domain === "gmail.com" || domain === "googlemail.com";
  return gmail ? `${local.replaceAll(".", "")}@gmail.com` : `${local}@${domain}`;
}

/**
 * The public mailbox services, where anyone may have an address: the maintained list of free mail
 * services, vendored (`pnpm refresh:free-mail-domains`; review B1), and the few it lacks. Joining
 * by email domain refuses them, since a domain anyone may sign up at proves no organization; and a
 * sign-up limit per email domain would stop everyone at once there, so the limit per person stands
 * for them instead.
 */
const publicMailboxes = new Set([
  ...freeMailDomainList.split("\n"),
  "hey.com",
  "proton.me",
  "tuta.com",
  "tuta.io",
  "tutanota.com",
]);

/** Whether `domain` or a domain it is under is in `set` or in `more`. */
const under = (domain: string, set: ReadonlySet<string>, more: readonly string[]) => {
  const extra = new Set(more.map((d) => d.trim().toLowerCase()));
  const parts = domain.split(".");
  return parts.some((_, i) => {
    const suffix = parts.slice(i).join(".");
    return set.has(suffix) || extra.has(suffix);
  });
};

/** An address at a public mailbox service, or at one of its subdomains. */
export function isPublicMailbox(email: string): boolean {
  const domain = emailDomain(email);
  return domain !== null && under(domain, publicMailboxes, []);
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
