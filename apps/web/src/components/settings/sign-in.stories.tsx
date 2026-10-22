import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { signInSettings } from "@/lib/tables";
import { administrator, mockApi, withShell } from "@/testing/stories";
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

/** Each rule a row of its own, from the profile, with no control: nothing here is set. */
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
