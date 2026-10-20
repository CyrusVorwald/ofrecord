/**
 * Whether the server that received a mail authenticated its From address (static review SB-3;
 * RFC 8601, RFC 7489), from the headers it added, the topmost being the receiving server's own:
 * Exchange Online's `X-MS-Exchange-Organization-AuthAs: Internal` for mail its own tenant sent (its
 * header firewall strips any an outside sender writes), or an `Authentication-Results` whose DMARC
 * passed, or Microsoft's composite authentication (`compauth=pass`), which Exchange Online and
 * Amazon SES both write. SPF or DKIM alone do not count: either may pass for a domain other than
 * the one the From address shows. A header lower in the list was written by a server before it,
 * which anyone may run, so only the first `Authentication-Results` is read.
 */
export function mailSenderAuthenticated(
  headers: readonly { name: string; value: string }[],
): boolean {
  const named = (name: string) =>
    headers.filter((h) => h.name.trim().toLowerCase() === name).map((h) => h.value);
  if (named("x-ms-exchange-organization-authas")[0]?.trim().toLowerCase() === "internal")
    return true;
  const results = named("authentication-results")[0];
  if (!results) return false;
  return /(^|[;\s])(dmarc|compauth)\s*=\s*pass\b/i.test(results);
}

/**
 * Amazon SES's receipt verdicts for a mail it received (`receipt.dmarcVerdict` and the rest): the
 * same rule, DMARC passing.
 */
export const sesSenderAuthenticated = (receipt: { dmarcVerdict?: { status?: string } }) =>
  receipt.dmarcVerdict?.status?.toUpperCase() === "PASS";
