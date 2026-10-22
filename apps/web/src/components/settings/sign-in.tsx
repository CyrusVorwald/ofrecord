import { useSuspenseQuery } from "@tanstack/react-query";
import type { Output } from "@/lib/api";
import { signInSettings } from "@/lib/tables";
import { SettingRow } from "./setting-row";
import { SettingsLayout } from "./settings-layout";

type SignIn = Output<"get-sign-in-settings">;

/** Each rule as one row, its name and one line, as Linear's Security page states its rules. */
export function signInRows(s: SignIn): { id: string; label: string; line: string }[] {
  const provider =
    s.provider === "workos"
      ? `Members sign in through your identity provider by single sign-on, connected through WorkOS (${s.issuer_host}).`
      : `Members sign in through your identity provider at ${s.issuer_host}, by OpenID Connect.`;
  const { total, multi_factor } = s.recent_sign_ins;
  return [
    { id: "provider", label: "Identity provider", line: provider },
    {
      id: "joining",
      label: "Who can join",
      line: s.invitation_only
        ? "Only people an administrator invites. An invitation becomes membership at the first sign-in with the invited email."
        : "Anyone the identity provider signs in.",
    },
    {
      id: "session",
      label: "Sessions",
      line: `A session lasts ${s.session_hours} hours, then members sign in again. Signing out of OfRecord signs out of the identity provider too.`,
    },
    {
      id: "factors",
      label: "Multi-factor",
      line:
        total === 0
          ? "Your identity provider decides whether a second factor is required. No one signed in in the last 30 days."
          : `Your identity provider decides whether a second factor is required. In the last 30 days, ${multi_factor} of ${total} sign-ins used more than one factor.`,
    },
    {
      id: "decisions",
      label: "Deciding",
      line: s.decisions_need_sign_in
        ? "Every decision needs a signed-in member. An emailed link opens OfRecord to sign in."
        : "Whoever an emailed link was sent to may decide from it without signing in, where a process allows it. A process can require signing in for a requirement.",
    },
    {
      id: "outside",
      label: "Outside participants",
      line: s.outside_participant_links
        ? "Outside participants act through a link sent to their email, for one assignment at a time. They have no account."
        : "Outside participants are off in this deployment.",
    },
    {
      id: "sso",
      label: "Single sign-on and directory sync",
      line: "Set up with OfRecord when your organization brings its own identity provider. Nothing here changes how people sign in.",
    },
  ];
}

/**
 * How people sign in (wave 7, SA-14; DECISIONS.md, "How people sign in"): the deployment profile's
 * rules, one row each, with no control, since nothing here is set by the organization.
 */
export function SignInPage() {
  const settings = useSuspenseQuery(signInSettings).data;
  return (
    <SettingsLayout section="Sign-in">
      <p className="text-sm text-muted-foreground">
        How people sign in to OfRecord here. These come from how OfRecord is deployed for you.
      </p>
      <div className="flex flex-col">
        {signInRows(settings).map((row) => (
          <SettingRow key={row.id} id={`sign-in-${row.id}`} label={row.label} line={row.line} />
        ))}
      </div>
    </SettingsLayout>
  );
}
