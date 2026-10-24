import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { joinDomains, roleList, signInSettings } from "@/lib/tables";
import { json } from "@/testing/fixtures";
import { administrator, mockApi, page, withShell, withToaster } from "@/testing/stories";
import { SignInPage } from "./sign-in";

const settings = (
  over: Partial<Output<"get-sign-in-settings">> = {},
): Output<"get-sign-in-settings"> => ({
  provider: "oidc",
  issuer_host: "id.kettlebasin.gov",
  invitation_only: true,
  session_hours: 12,
  recent_sign_ins: { total: 41, multi_factor: 38 },
  decisions_need_sign_in: false,
  outside_participant_links: true,
  ...over,
});
const reader = () => {
  const s = administrator();
  return {
    ...s,
    permissions: {
      ...s.permissions,
      organization: [...s.permissions.organization, "org.audit.read"],
    },
  };
};

const meta = {
  title: "Settings/How people sign in",
  component: SignInPage,
  parameters: {
    layout: "fullscreen",
    queries: [
      [signInSettings.queryKey, settings()],
      [keys.session(), reader()],
    ],
  },
  beforeEach: () => mockApi([]),
  decorators: [withShell],
} satisfies Meta<typeof SignInPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each rule a row of its own, from the profile, with no control for a reader who sets nothing. */
export const Rules: Story = {
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(
        "Members sign in through your identity provider at id.kettlebasin.gov, by OpenID Connect.",
      ),
    ).toBeVisible();
    await expect(
      canvas.getByText(/In the last 30 days, 38 of 41 sign-ins used more than one factor\./),
    ).toBeVisible();
    await expect(
      canvas.getByText(
        /Set up with OfRecord when your organization brings its own identity provider/,
      ),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /change|edit|save/i })).toBeNull();
    await expect(canvas.queryAllByRole("combobox")).toEqual([]);
  },
};

/** A deployment that needs sign-in to decide and has outside participants off says so. */
export const Strict: Story = {
  parameters: {
    queries: [
      [
        signInSettings.queryKey,
        settings({
          decisions_need_sign_in: true,
          outside_participant_links: false,
          recent_sign_ins: { total: 0, multi_factor: 0 },
        }),
      ],
      [keys.session(), reader()],
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Every decision needs a signed-in member/)).toBeVisible();
    await expect(
      canvas.getByText("Outside participants are off in this deployment."),
    ).toBeVisible();
    await expect(canvas.getByText(/No one signed in in the last 30 days/)).toBeVisible();
  },
};

const at = "2026-09-20T09:00:00.000Z";
const REQUESTER = "0190a000-0000-7000-8000-00000000c101";
const roles = page([
  {
    id: REQUESTER,
    name: "Requester",
    permissions: ["project.read", "project.write"],
    is_builtin: true,
    created_at: at,
  },
  {
    id: "0190a000-0000-7000-8000-00000000c102",
    name: "Admin",
    permissions: ["org.manage"],
    is_builtin: true,
    created_at: at,
  },
]);
let sent: Record<string, unknown>[] = [];
const RECORD = "ofrecord-domain-verification=0123456789abcdef0123456789abcdef";
type Domain = { domain: string; verified_by: "address" | "dns" | null; verified_at: string | null };
const domain = (name: string, verified_by: Domain["verified_by"]): Domain & { record: string } => ({
  domain: name,
  verified_by,
  verified_at: verified_by ? at : null,
  record: RECORD,
});
const joining = (domains: ReturnType<typeof domain>[], role_id: string | null, offered = true) => ({
  domains,
  role_id,
  own_domain: "kettlebasin.org",
  offered,
  dns: true,
});
const manager = () => {
  const s = reader();
  return {
    ...s,
    permissions: {
      ...s.permissions,
      organization: [...s.permissions.organization, "org.manage", "org.members.manage"],
    },
  };
};
const joinQueries = (join: ReturnType<typeof joining>) => [
  [signInSettings.queryKey, settings()],
  [keys.session(), manager()],
  [joinDomains.queryKey, join],
  [roleList.queryKey, roles],
];

/**
 * Joining by email domain (owner, 22 October; review B1 to S3), as Linear's allowed domains: off,
 * an administrator adds their own address's domain, verified at once, choosing a role that manages
 * nothing; sent at once and said in a toast.
 */
export const LetADomainJoin: Story = {
  parameters: { queries: joinQueries(joining([], null)) },
  decorators: [withToaster],
  beforeEach: () => {
    sent = [];
    const on = joining([domain("kettlebasin.org", "address")], REQUESTER);
    mockApi([
      [
        /POST \/api\/v1\/organization\/join-domains$/,
        (_request, body) => {
          sent.push(body);
          return json(200, on);
        },
      ],
      [/GET \/api\/v1\/organization\/join-domains$/, () => json(200, on)],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByText(/^People an administrator invites\. An invitation/),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Add domain" }));
    const form = within(within(document.body).getByRole("form", { name: "Add domain" }));
    await expect(form.getByRole("textbox", { name: "Domain" })).toHaveValue("kettlebasin.org");
    const role = form.getByRole("combobox", { name: "They join as" });
    await expect(within(role).queryByRole("option", { name: "Admin" })).toBeNull();
    await userEvent.selectOptions(role, "Requester");
    await userEvent.click(form.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(sent).toEqual([{ domain: "kettlebasin.org", role_id: REQUESTER }]));
    await expect(
      await within(document.body).findByText("Anyone at kettlebasin.org can now join"),
    ).toBeVisible();
    await expect(
      await canvas.findByText(
        /anyone who signs up with a verified address at kettlebasin\.org, who joins as Requester/,
      ),
    ).toBeVisible();
    await expect(canvas.getByText("Verified by your address there.")).toBeVisible();
  },
};

/** A domain waiting for its TXT record: the record to add, and Verify, which checks it. */
export const VerifyADomainByDNS: Story = {
  parameters: {
    queries: joinQueries(joining([domain("branch.example", null)], REQUESTER)),
  },
  decorators: [withToaster],
  beforeEach: () => {
    sent = [];
    const on = joining([domain("branch.example", "dns")], REQUESTER);
    mockApi([
      [
        /POST \/api\/v1\/organization\/join-domains\/branch\.example\/verify$/,
        (_request, body) => {
          sent.push(body ?? {});
          return json(200, on);
        },
      ],
      [/GET \/api\/v1\/organization\/join-domains$/, () => json(200, on)],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(RECORD)).toBeVisible();
    // Waiting for its record, the domain lets no one in yet.
    await expect(
      canvas.getByText(/^People an administrator invites\. An invitation/),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Verify" }));
    await expect(
      await within(document.body).findByText("Anyone at branch.example can now join"),
    ).toBeVisible();
    await expect(await canvas.findByText("Verified by its DNS record.")).toBeVisible();
  },
};

/** A deployment with no sign-up page: the row says joining by domain needs it, and offers nothing. */
export const JoiningNotOffered: Story = {
  parameters: { queries: joinQueries(joining([], null, false)) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(/needs the sign-up page, which this deployment does not offer/),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Add domain" })).toBeNull();
  },
};
