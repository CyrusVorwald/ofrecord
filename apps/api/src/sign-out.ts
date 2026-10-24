import type { IdentityPort } from "@ofrecord/ports";

/**
 * Where a sign-out form's post may end (docs/security.md, headers): `POST /auth/sign-out` answers
 * with a redirect to the identity provider's sign-out page, and a browser holds the redirect to the
 * page's `form-action` too, so a page with that form allows the provider's origin beside its own.
 * The origin is the provider's `end_session_endpoint`, read in the background from its discovery as
 * the app starts, never while a page waits: `current()` is null when the provider has none (sign-out
 * ends on the app), and undefined until it was read or while the provider cannot be reached, when a
 * page names no `form-action` rather than refuse a sign-out that may still leave for it.
 */
export interface SignOutTarget {
  current(): string | null | undefined;
  /** Reads the provider's sign-out origin, once it is known, or tries again; never rejects. */
  read(): Promise<string | null | undefined>;
}

export function signOutTarget(
  identity: Pick<IdentityPort, "signOutUrl">,
  publicUrl: string,
): SignOutTarget {
  let known: string | null | undefined;
  let reading: Promise<string | null | undefined> | undefined;
  const read = () => {
    if (known !== undefined) return Promise.resolve(known);
    reading ??= identity
      .signOutUrl({ postSignOutRedirectUri: `${new URL(publicUrl).origin}/auth/signed-out` })
      .then(
        (url) => {
          known = url ? new URL(url).origin : null;
          return known;
        },
        () => undefined,
      )
      .finally(() => {
        reading = undefined;
      });
    return reading;
  };
  void read();
  return {
    current() {
      if (known === undefined) void read();
      return known;
    },
    read,
  };
}

/** The `form-action` directive for a page that may post to sign out, or none while the target is unknown. */
export const signOutFormAction = (target: string | null | undefined): string | undefined =>
  target === undefined ? undefined : `form-action 'self'${target ? ` ${target}` : ""}`;
