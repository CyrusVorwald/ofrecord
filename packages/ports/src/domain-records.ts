import { Resolver } from "node:dns/promises";

/**
 * A domain's DNS TXT records (owner, 22 October; review B1): the proof that an organization holds a
 * domain it lets people join by, as Linear claims a domain by a TXT record at its root. Each
 * record's strings joined, as RFC 7208 reads a long one split in parts.
 */
export interface DomainRecordsPort {
  /** The domain's TXT records; none for a domain with none or that does not exist. */
  txt(domain: string): Promise<string[]>;
}

/** The record an Organization publishes at its domain to verify it, by the token it was given. */
export const domainVerificationRecord = (token: string) => `ofrecord-domain-verification=${token}`;

/** The system's resolver, with a timeout, so a slow server answers "not found yet" in seconds. */
export function systemDomainRecords(timeoutMs = 5000): DomainRecordsPort {
  const resolver = new Resolver({ timeout: timeoutMs, tries: 2 });
  return {
    async txt(domain) {
      try {
        return (await resolver.resolveTxt(domain)).map((parts) => parts.join(""));
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "ENOTFOUND" || code === "ENODATA") return [];
        throw error;
      }
    },
  };
}
