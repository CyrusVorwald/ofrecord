import { joinableRole } from "@ofrecord/schemas/permission-text";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import { useForm } from "@tanstack/react-form";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, Select, selectOptions, TextField } from "@/components/fields";
import type { Output } from "@/lib/api";
import { mayRun, useSession } from "@/lib/session";
import { joinDomains, roleList, signInSettings } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";
import { SettingRow } from "./setting-row";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type SignIn = Output<"get-sign-in-settings">;

/** Each rule as one row, its name and one line, as Linear's Security page states its rules. */
function signInRows(s: SignIn): { id: string; label: string; line: string }[] {
  const provider =
    s.provider === "workos"
      ? `Members sign in through your identity provider by single sign-on, connected through WorkOS (${s.issuer_host}).`
      : `Members sign in through your identity provider at ${s.issuer_host}, by OpenID Connect.`;
  const { total, multi_factor } = s.recent_sign_ins;
  return [
    { id: "provider", label: "Identity provider", line: provider },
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
      <div className="flex flex-col">
        {signInRows(settings).map((row, i) => (
          <Fragment key={row.id}>
            <SettingRow id={`sign-in-${row.id}`} label={row.label} line={row.line} />
            {i === 0 && <JoinRow invitationOnly={settings.invitation_only} />}
          </Fragment>
        ))}
      </div>
    </SettingsLayout>
  );
}

type Join = Output<"get-join-domains">;

/** Who can join, in one line: by invitation, and anyone at the verified domains, with their role. */
function joinLine(
  invitationOnly: boolean,
  join: Join | undefined,
  role: string | undefined,
): string {
  if (!invitationOnly) return "Anyone the identity provider signs in.";
  const invited =
    "People an administrator invites. An invitation becomes membership at the first sign-in with the invited email.";
  const verified = join?.domains.filter((d) => d.verified_at).map((d) => d.domain) ?? [];
  if (verified.length === 0) return invited;
  return `People an administrator invites, and anyone who signs up with a verified address at ${verified.join(", ")}, who joins as ${role ?? "the chosen role"} across the organization.`;
}

/** How a domain was verified, or what it waits for. */
const verifiedText = (d: Join["domains"][number]) =>
  d.verified_by === "address"
    ? "Verified by your address there."
    : d.verified_by === "dns"
      ? "Verified by its DNS record."
      : "Waiting for its DNS record. Add a TXT record at the domain with this value, then verify:";

/**
 * Who can join (owner, 22 October; review B1 to S3), as Linear's allowed email domains and Slack's
 * approved domains: by invitation, and anyone with a verified address at a domain added here,
 * verified at once by the administrator's own address there or by a DNS TXT record, who joins
 * from sign-up with the role chosen here, never one that manages anything. Who may join is access,
 * so each change is sent at once, with no Undo, and said in a toast. Where the deployment offers
 * no sign-up page, the row says so and offers nothing (review N3).
 */
function JoinRow({ invitationOnly }: { invitationOnly: boolean }) {
  const session = useSession();
  const may = mayRun(session, "add-join-domain");
  const join = useQuery({ ...joinDomains, enabled: may }).data;
  const roles = (useQuery(roleList).data?.items ?? []).filter((r) => joinableRole(r.permissions));
  const role = roles.find((r) => r.id === join?.role_id)?.name;
  const offered = join?.offered !== false;
  return (
    <SettingRow
      id="sign-in-joining"
      label="Who can join"
      line={
        offered
          ? joinLine(invitationOnly, join, role)
          : "People an administrator invites. Joining by email domain needs the sign-up page, which this deployment does not offer."
      }
      control={may && offered && join && <AddDomain join={join} roles={roles} />}
    >
      {may && offered && join && join.domains.length > 0 && (
        <JoinDomains join={join} roles={roles} />
      )}
    </SettingRow>
  );
}

/** The domains people may join by, each verified or with its record to add, and the role they get. */
function JoinDomains({ join, roles }: { join: Join; roles: { id: string; name: string }[] }) {
  const invalidates = [joinDomains.queryKey];
  const verify = useWrite("verify-join-domain", { invalidates });
  const remove = useWrite("remove-join-domain", { invalidates });
  const setRole = useWrite("update-join-role", { invalidates });
  const offline = useOfflineReason();
  const pendingOn = (write: typeof verify, domain: string) =>
    write.isPending && write.variables?.input.domain === domain;
  const error =
    verify.error ?? remove.error ?? (problemAt(setRole.error, "role_id") ? null : setRole.error);
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label="Domains people may join by" className="flex flex-col gap-2">
        {join.domains.map((d) => (
          <li key={d.domain} className="flex flex-col gap-1 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 font-medium break-all">{d.domain}</span>
              <span className="ms-auto flex gap-2">
                {!d.verified_at && (
                  <CommandButton
                    variant="outline"
                    size="sm"
                    touch
                    pending={pendingOn(verify, d.domain)}
                    aria-describedby={offline}
                    onClick={() =>
                      verify.mutate(
                        { domain: d.domain },
                        { onSuccess: () => say(`Anyone at ${d.domain} can now join`) },
                      )
                    }
                  >
                    Verify
                  </CommandButton>
                )}
                <CommandButton
                  variant="ghost"
                  size="sm"
                  touch
                  pending={pendingOn(remove, d.domain)}
                  aria-describedby={offline}
                  onClick={() =>
                    remove.mutate(
                      { domain: d.domain },
                      { onSuccess: () => say(`People at ${d.domain} can no longer join`) },
                    )
                  }
                >
                  Remove
                </CommandButton>
              </span>
            </div>
            <p className="text-muted-foreground">{verifiedText(d)}</p>
            {!d.verified_at && (
              <code className="rounded bg-muted px-2 py-1 font-mono text-sm break-all">
                {d.record}
              </code>
            )}
          </li>
        ))}
      </ul>
      <Select
        id="join-role-in-force"
        label="They join as"
        value={join.role_id ?? ""}
        onChange={(role_id) =>
          role_id &&
          setRole.mutate(
            { role_id },
            {
              onSuccess: () =>
                say(`People who join get ${roles.find((r) => r.id === role_id)?.name ?? "it"}`),
            },
          )
        }
        disabled={setRole.isPending}
        problem={problemAt(setRole.error, "role_id")}
      >
        {selectOptions(roles.map((r) => [r.id, r.name]))}
      </Select>
      {error && <ErrorMessage error={error} />}
    </div>
  );
}

/**
 * Add domain, in a popover at its button so the rows never move: the domain, the administrator's
 * own offered first, and, while the organization has none, the role people who join get.
 */
function AddDomain({ join, roles }: { join: Join; roles: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false);
  const save = useWrite("add-join-domain", { invalidates: [joinDomains.queryKey] });
  const offline = useOfflineReason();
  const listed = new Set(join.domains.map((d) => d.domain));
  const own = join.own_domain;
  const form = useForm({
    defaultValues: { domain: own && !listed.has(own) ? own : "", role_id: join.role_id ?? "" },
    onSubmit: ({ value }) => {
      const domain = value.domain.trim().toLowerCase();
      save.mutate(
        { domain, ...(value.role_id ? { role_id: value.role_id } : {}) },
        {
          onSuccess: (state) => {
            setOpen(false);
            form.reset();
            const added = state.domains.find((d) => d.domain === domain);
            say(
              added?.verified_at
                ? `Anyone at ${domain} can now join`
                : `Add the TXT record at ${domain}, then verify it`,
            );
          },
        },
      );
    },
  });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="outline" touch />}>Add domain</PopoverTrigger>
      <PopoverContent align="end" className="w-80" aria-label="Add domain">
        <form
          noValidate
          aria-label="Add domain"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <form.Field name="domain">
            {(field) => (
              <TextField
                id="join-domain"
                label="Domain"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                problem={problemAt(save.error, "domain")}
                description={
                  own
                    ? `Your address's domain, ${own}, is verified at once. Another needs a DNS record.`
                    : "Your address is at a public mail service, so a domain needs a DNS record."
                }
              />
            )}
          </form.Field>
          {!join.role_id && (
            <form.Field name="role_id">
              {(field) => (
                <Select
                  id="join-role"
                  label="They join as"
                  value={field.state.value}
                  onChange={field.handleChange}
                  problem={problemAt(save.error, "role_id")}
                  description="People who join get this role across the organization."
                >
                  <NativeSelectOption value="">Choose a role</NativeSelectOption>
                  {selectOptions(roles.map((r) => [r.id, r.name]))}
                </Select>
              )}
            </form.Field>
          )}
          {save.error && !problemAt(save.error, "domain") && !problemAt(save.error, "role_id") && (
            <ErrorMessage error={save.error} />
          )}
          <div className="flex gap-2">
            <CommandButton type="submit" touch pending={save.isPending} aria-describedby={offline}>
              Add
            </CommandButton>
            <Button variant="ghost" touch onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
