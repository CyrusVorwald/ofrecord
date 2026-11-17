import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { oauthClientList, permissionRules } from "@/lib/settings";
import { failure, json } from "@/testing/fixtures";
import {
  administrator,
  grants,
  mockApi,
  PROJECT_ID,
  phone,
  projectAdministrator,
  projectsQuery,
  type Route,
  withShell,
} from "@/testing/stories";
import { PermissionsPage } from "./permissions";

type Rules = Output<"list-permission-rules">;
type Client = Output<"list-oauth-clients">["items"][number];
const rule = (n: number, fields: Partial<Rules["rules"][number]> = {}): Rules["rules"][number] => ({
  rule_id: `0190a000-0000-7000-8000-0000000000a${n}`,
  version: 2,
  layer: "organization",
  project_id: null,
  owner_actor_id: null,
  effect: "deny",
  name: `Sentinel rule ${n}`,
  operations: ["follow-case"],
  channels: ["mcp:claude-code"],
  processes: [],
  fields: [],
  judge_required: false,
  examples: [{ operation: "follow-case", channel: "mcp:claude-code", expect: "deny" }],
  removed: false,
  installation_id: null,
  created_at: "2026-10-14T09:00:00.000Z",
  created_by_actor_id: "0190a000-0000-7000-8000-000000000001",
  ...fields,
});
const client: Client = {
  id: "0190a000-0000-7000-8000-0000000000c1",
  client_id: "https://claude.example/client.json",
  kind: "metadata_document",
  name: "Claude Code",
  channel: "mcp:claude-code",
  redirect_uris: ["http://127.0.0.1:43123/callback"],
  access: "write",
  api_version: "2026-10-11",
  allowed_by_actor_id: "0190a000-0000-7000-8000-000000000001",
  created_at: "2026-10-12T09:00:00.000Z",
  revoked_at: null,
};
const projectRule = rule(2, {
  layer: "project",
  project_id: PROJECT_ID,
  effect: "draft",
  name: "Sentinel comments are drafted",
  operations: ["create-comment"],
  channels: ["mcp"],
  examples: [{ operation: "create-comment", channel: "mcp", expect: "draft" }],
});
const rules: Rules = {
  rules: [rule(1), projectRule],
  modes: [
    {
      layer: "organization",
      project_id: null,
      owner_actor_id: null,
      channel_kind: "mcp",
      modes: ["read_only", "draft_all"],
    },
  ],
};
let sent: Record<string, unknown>[] = [];
let asked: string[] = [];
let removed: string[] = [];

/** The explanation the server gives: the project rule decides, which the page names by its name. */
const explained = {
  effect: "draft",
  why: ["permission"],
  rule: { kind: "rule", layer: "project", id: projectRule.rule_id, version: 2, effect: "draft" },
  matched: [
    { kind: "rule", layer: "project", id: projectRule.rule_id, version: 2, effect: "draft" },
  ],
  chain: [],
  sentence: "Create comment is drafted for you to send, under a rule of the project.",
};

const api =
  (writes: Route[] = [], read: Rules = rules) =>
  () => {
    sent = [];
    asked = [];
    removed = [];
    mockApi([
      ...writes,
      [
        /POST \/api\/v1\/permission-rules\/[^/]+\/remove/,
        (request) => {
          const id = new URL(request.url).pathname.split("/")[4] ?? "";
          removed.push(id);
          return json(200, { ...rules.rules.find((r) => r.rule_id === id), removed: true });
        },
      ],
      [
        /POST \/api\/v1\/permission-modes/,
        (_r, body) => {
          sent.push(body);
          return json(200, { modes: [] });
        },
      ],
      [
        /POST \/api\/v1\/permission-rules$/,
        (_r, body) => {
          sent.push(body);
          return json(201, rule(3, body as never));
        },
      ],
      [
        /GET \/api\/v1\/permission-rules\/explain/,
        (request) => {
          asked.push(new URL(request.url).search);
          return json(200, explained);
        },
      ],
      [
        /GET \/api\/v1\/permission-rules/,
        () => json(200, { ...read, rules: read.rules.filter((r) => !removed.includes(r.rule_id)) }),
      ],
      [/GET \/api\/v1\/oauth-clients/, () => json(200, { items: [client], next_cursor: null })],
      [
        /GET \/api\/v1\/projects\/[^/]+\/processes/,
        () => json(200, { items: [], next_cursor: null }),
      ],
    ]);
  };

/** The page's reads, seeded: the rules, the allowed clients, the projects, and the reader. */
const queries = ({
  read = rules,
  reader = administrator(),
  projects = projectsQuery(),
}: {
  read?: Rules;
  reader?: ReturnType<typeof administrator>;
  projects?: ReturnType<typeof projectsQuery>;
} = {}) => [
  [permissionRules.queryKey, read],
  [oauthClientList.queryKey, { items: [client] }],
  projects,
  [keys.session(), reader],
];

type Play = NonNullable<StoryObj<typeof PermissionsPage>["play"]>;
type Context = Parameters<Play>[0];

/** Opens Sentinel rule 1's edit and saves it as it is; answers its form. */
const saveRuleOne = async (canvas: Context["canvas"], userEvent: Context["userEvent"]) => {
  await userEvent.click(canvas.getByRole("button", { name: /Edit Sentinel rule 1/ }));
  const form = within(
    await within(document.body).findByRole("form", { name: "Edit Sentinel rule 1" }),
  );
  await userEvent.click(form.getByRole("button", { name: "Save rule" }));
  return form;
};

const meta = {
  title: "Settings/Permissions",
  component: PermissionsPage,
  parameters: {
    layout: "fullscreen",
    queries: queries(),
  },
  beforeEach: api(),
  decorators: [withShell],
} satisfies Meta<typeof PermissionsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each channel's loosest offered mode as one select with what members and projects may choose; the
 * rules as sentences, each naming its client and its Project by name; and the check, in the first
 * Project, naming the rule that decides.
 */
/**
 * Escape in the check's Operation field, its list closed, keeps the operation chosen and goes on
 * to the page, as a layer around the field would hear it: Base UI's combobox would keep the key.
 */
export const OperationEscapeKeeps: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const field = await canvas.findByRole("combobox", { name: "Operation" });
    await waitFor(() => expect(field).not.toHaveValue(""));
    const before = (field as HTMLInputElement).value;
    const heard: string[] = [];
    const listen = (event: KeyboardEvent) => heard.push(event.key);
    canvasElement.ownerDocument.addEventListener("keydown", listen);
    try {
      await userEvent.click(field);
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(field).toHaveAttribute("aria-expanded", "false"));
      heard.length = 0;
      await userEvent.keyboard("{Escape}");
      await expect(heard).toEqual(["Escape"]);
      await expect(field).toHaveValue(before);
    } finally {
      canvasElement.ownerDocument.removeEventListener("keydown", listen);
    }
  },
};

/**
 * A rule's row has no control at rest, as Linear's settings rows: pressing it edits it, and its
 * menu, under the pointer or with focus, offers Edit and Remove, which confirms in place.
 */
export const RuleMenu: Story = {
  play: async ({ canvas, userEvent }) => {
    const list = canvas.getByRole("list", { name: "Rules" });
    await expect(within(list).queryByRole("button", { name: /^Remove/ })).toBeNull();
    const menu = within(list).getByRole("button", { name: "Actions for Sentinel rule 1" });
    await expect(getComputedStyle(menu).opacity).toBe("0");
    menu.focus();
    await waitFor(() => expect(getComputedStyle(menu).opacity).toBe("1"));
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Remove" }));
    const asked = await within(document.body).findByRole("alertdialog", {
      name: "Remove Sentinel rule 1?",
    });
    await expect(asked).toHaveAccessibleDescription(
      "Remove Sentinel rule 1. Acts it decided keep naming this version.",
    );
    await userEvent.keyboard("{Escape}");
    // Opened from the menu, focus goes back to the rule.
    await waitFor(() =>
      expect(within(list).getByRole("button", { name: /Edit Sentinel rule 1/ })).toHaveFocus(),
    );
  },
};

/**
 * Remove takes the rule from the list and hands focus to the next rule, so a keyboard goes on down
 * the list (D-1).
 */
export const RemoveRule: Story = {
  play: async ({ canvas, userEvent }) => {
    const list = canvas.getByRole("list", { name: "Rules" });
    await userEvent.click(
      within(list).getByRole("button", { name: "Actions for Sentinel rule 1" }),
    );
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Remove" }));
    const confirm = await within(document.body).findByRole("alertdialog", {
      name: "Remove Sentinel rule 1?",
    });
    await userEvent.click(within(confirm).getByRole("button", { name: "Remove rule" }));
    await waitFor(() => expect(removed).toEqual([rule(1).rule_id]));
    await waitFor(() =>
      expect(within(list).queryByRole("button", { name: /Edit Sentinel rule 1/ })).toBeNull(),
    );
    await waitFor(() =>
      expect(
        within(list).getByRole("button", { name: /Edit Sentinel comments are drafted/ }),
      ).toHaveFocus(),
    );
  },
};

export const Rules: Story = {
  play: async ({ canvas }) => {
    const modes = canvas.getByRole("list", { name: "Modes" });
    await expect(
      within(modes).getByRole("combobox", { name: "Loosest mode for MCP clients" }),
    ).toHaveValue("draft_all");
    await expect(
      within(modes).getByText("Members and projects may choose read only or draft every write."),
    ).toBeVisible();
    const list = canvas.getByRole("list", { name: "Rules" });
    await expect(
      within(list).getByText("Refuses Follow case through Claude Code · Organization"),
    ).toBeVisible();
    await expect(
      within(list).getByText("Drafts Create comment through any MCP client · Purchasing"),
    ).toBeVisible();
    await expect(canvas.queryByText(/mcp:|follow-case/)).toBeNull();
    // The check's answer is a status, as each mode's sentence is.
    await waitFor(() =>
      expect(
        canvas
          .getByText(
            "Create comment is drafted for you to send, under the rule Sentinel comments are drafted.",
          )
          .closest('[role="status"]'),
      ).not.toBeNull(),
    );
    await expect(asked[0]).toContain(`project_id=${PROJECT_ID}`);
  },
};

/** Choosing a looser mode offers every mode up to it, saved at once. */
export const ChangeModes: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Loosest mode for MCP clients" }),
      "read_only",
    );
    await waitFor(() =>
      expect(sent).toEqual([{ layer: "organization", channel_kind: "mcp", modes: ["read_only"] }]),
    );
  },
};

/** Answers a held write when the story says: a refusal of the mode. */
let answerMode: (response: Response) => void = () => {};

/**
 * While a mode is saved, its select shows the mode picked, unchangeable, and its row says
 * "Saving…", focus kept on the select; refused, the stored mode shows again with why (D-2).
 */
export const ModeWhileSaving: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/permission-modes/,
      (_r, body) => {
        sent.push(body);
        return new Promise<Response>((resolve) => {
          answerMode = resolve;
        });
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const select = canvas.getByRole("combobox", { name: "Loosest mode for MCP clients" });
    const row = select.closest("li") as HTMLElement;
    await userEvent.selectOptions(select, "read_only");
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(select).toHaveValue("read_only");
    await expect(select).toHaveAttribute("aria-disabled", "true");
    await expect(within(row).getByText("Saving…")).toBeVisible();
    await expect(select).toHaveFocus();
    // No press reaches it while it is saved, so its list cannot open on a tap either (iOS Safari
    // opens the picker on the tap, after mousedown): user-event refuses the click.
    await expect(getComputedStyle(select).pointerEvents).toBe("none");
    await expect(userEvent.click(select)).rejects.toThrow(/pointer-events/);
    const box = select.getBoundingClientRect();
    await expect(
      document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
    ).not.toBe(select);
    // A press beside it, on its field, leaves focus on it: the press's default, which would move
    // focus, is prevented.
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    (select.closest('[data-slot="field"]') as HTMLElement).dispatchEvent(press);
    await expect(press.defaultPrevented).toBe(true);
    await expect(select).toHaveFocus();
    // A key that would change it is held back; Escape and Tab pass, so focus can leave and come back.
    const key = (name: string) => {
      const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
      select.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await expect(key("ArrowDown")).toBe(true);
    await expect(key("Escape")).toBe(false);
    await expect(key("Tab")).toBe(false);
    await userEvent.tab();
    await expect(select).not.toHaveFocus();
    await userEvent.tab({ shift: true });
    await expect(select).toHaveFocus();
    await expect(select).toHaveValue("read_only");
    // Dimmed once, by its own wrapper: nothing up to the row dims it again.
    const wrapper = select.parentElement as HTMLElement;
    await expect(getComputedStyle(wrapper).opacity).toBe("0.5");
    for (let at = wrapper.parentElement; at && at !== row; at = at.parentElement)
      await expect(getComputedStyle(at).opacity).toBe("1");
    // Another pick while it is saved changes nothing.
    await userEvent.selectOptions(select, "draft_all");
    await expect(sent).toHaveLength(1);
    await expect(select).toHaveValue("read_only");
    answerMode(json(400, failure("invalid", "Sentinel the mode was refused.")));
    await waitFor(() => expect(select).toHaveValue("draft_all"));
    await expect(within(row).getByText("Sentinel the mode was refused.")).toBeVisible();
    await expect(
      within(row).getByText("Members and projects may choose read only or draft every write."),
    ).toBeVisible();
    await expect(select).toHaveFocus();
  },
};

/** A Project's own mode, chosen from what the organization offers, saves at the project layer. */
export const ProjectModes: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Modes for" }),
      "Purchasing",
    );
    await expect(canvas.getByText(/What Purchasing chooses for each channel/)).toBeVisible();
    const mcp = canvas.getByRole("combobox", { name: "Mode for MCP clients" });
    await expect(
      within(mcp)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["As the organization sets", "Read only", "Draft every write"]);
    await userEvent.selectOptions(mcp, "draft_all");
    await waitFor(() =>
      expect(sent).toEqual([
        { layer: "project", project_id: PROJECT_ID, channel_kind: "mcp", modes: ["draft_all"] },
      ]),
    );
  },
};

/** With no rules, the empty line offers Add rule, the one control. */
export const NoRules: Story = {
  parameters: { queries: queries({ read: { rules: [], modes: [] } }) },
  beforeEach: api([], { rules: [], modes: [] }),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/No rules\. The tiers decide/)).toBeVisible();
    await expect(canvas.getAllByRole("button", { name: "Add rule" })).toHaveLength(1);
  },
};

/**
 * Add rule: operations found by typing, the example following the first one, and the rule saved
 * with it; the operations come from the registry, not a fixed few.
 */
export const AddRule: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add rule" }));
    const form = within(await within(document.body).findByRole("form", { name: "Add a rule" }));
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), "No client removes members");
    await userEvent.type(form.getByRole("combobox", { name: "Operations" }), "remove mem");
    await userEvent.click(
      await within(document.body).findByRole("option", { name: "Remove member" }),
    );
    await expect(form.getByRole("combobox", { name: "Example 1" })).toHaveValue("remove-member");
    await expect(form.getByRole("combobox", { name: "Should" })).toHaveValue("deny");
    await userEvent.click(form.getByRole("button", { name: "Add rule" }));
    await waitFor(() =>
      expect(sent).toEqual([
        {
          layer: "organization",
          effect: "deny",
          name: "No client removes members",
          operations: ["remove-member"],
          channels: [],
          examples: [{ operation: "remove-member", channel: "mcp", expect: "deny" }],
        },
      ]),
    );
    // Added, the dialog hands focus back to Add rule (D-19).
    await waitFor(() =>
      expect(canvas.getAllByRole("button", { name: "Add rule" })[0]).toHaveFocus(),
    );
  },
};

/** The server's save-time check shows the example's own sentence under it, in the dialog. */
export const ExampleRefused: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/permission-rules$/,
      () =>
        json(
          400,
          failure("invalid", "Sentinel example 1 gets drafted, not refused.", {
            issues: [
              {
                path: ["examples", 0, "expect"],
                message: "Sentinel example 1 gets drafted, not refused.",
              },
            ],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await saveRuleOne(canvas, userEvent);
    const should = form.getByRole("combobox", { name: "Should" });
    await waitFor(() =>
      expect(should).toHaveAccessibleDescription(/Sentinel example 1 gets drafted/),
    );
    await expect(should).toHaveFocus();
  },
};

/** Pressing a rule opens it in a dialog: Save sends a new version of the same rule, its place kept. */
export const EditRule: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: /Edit Sentinel comments are drafted/ }),
    );
    const form = within(
      await within(document.body).findByRole("form", {
        name: "Edit Sentinel comments are drafted",
      }),
    );
    await expect(form.getByRole("combobox", { name: "Where" })).toBeDisabled();
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Does" }), "deny");
    await userEvent.click(form.getByRole("button", { name: "Save rule" }));
    await waitFor(() =>
      expect(sent).toEqual([
        expect.objectContaining({
          rule_id: projectRule.rule_id,
          layer: "project",
          project_id: PROJECT_ID,
          effect: "deny",
          examples: [
            {
              project_id: PROJECT_ID,
              operation: "create-comment",
              channel: "mcp",
              expect: "draft",
            },
          ],
        }),
      ]),
    );
    // Saved, focus goes back to the rule (D-19).
    await waitFor(() =>
      expect(
        canvas.getByRole("button", { name: /Edit Sentinel comments are drafted/ }),
      ).toHaveFocus(),
    );
  },
};

/** The rule's version the list reads, which a story moves on as another administrator saves. */
let readVersion = 2;

/**
 * An edit names the version its dialog opened on: the list read again meanwhile does not move it,
 * Escape keeps it with the typing, and a save lets it go, so the next edit names the version read
 * since (R1-6).
 */
export const EditSendsItsVersion: Story = {
  beforeEach: () => {
    readVersion = 2;
    return api([
      [
        /GET \/api\/v1\/permission-rules$/,
        () =>
          json(200, {
            ...rules,
            rules: rules.rules.map((r, i) =>
              i === 0 && readVersion > 2
                ? { ...r, version: readVersion, name: `Sentinel rule 1, version ${readVersion}` }
                : { ...r, version: readVersion },
            ),
          }),
      ],
    ])();
  },
  play: async ({ canvas, userEvent }) => {
    const edit = () => canvas.getByRole("button", { name: /Edit Sentinel rule 1/ });
    const dialog = (name: string) =>
      within(document.body).findByRole("form", { name: `Edit ${name}` });
    const closed = () =>
      waitFor(() => expect(within(document.body).queryByRole("form")).toBeNull());
    // Another administrator saves `version`, and the list reads it as a mode is changed.
    const savedElsewhere = async (version: number) => {
      readVersion = version;
      const before = sent.length;
      await userEvent.selectOptions(
        canvas.getByRole("combobox", { name: "Loosest mode for MCP clients" }),
        "read_only",
      );
      await waitFor(() => expect(sent).toHaveLength(before + 1));
      await waitFor(() => expect(edit()).toHaveAccessibleName(/version /));
    };
    await userEvent.click(edit());
    await dialog("Sentinel rule 1");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(edit()).toHaveFocus());
    await savedElsewhere(3);
    // Kept through Escape: the dialog still shows version 2, and saving it names version 2.
    await userEvent.click(edit());
    const kept = within(await dialog("Sentinel rule 1"));
    await expect(kept.getByRole("textbox", { name: "Name" })).toHaveValue("Sentinel rule 1");
    await userEvent.click(kept.getByRole("button", { name: "Save rule" }));
    await waitFor(() =>
      expect(sent.at(-1)).toEqual(
        expect.objectContaining({
          rule_id: rule(1).rule_id,
          base_version: 2,
          name: "Sentinel rule 1",
        }),
      ),
    );
    await closed();
    // Let go once saved: the next edit opens on version 3, the one the list now reads.
    await waitFor(() => expect(edit()).toHaveFocus());
    await userEvent.click(edit());
    await dialog("Sentinel rule 1, version 3");
    await userEvent.keyboard("{Escape}");
    await closed();
    await savedElsewhere(4);
    // Let go once cancelled: the edit kept on version 3 is discarded, and the next opens on 4.
    await userEvent.click(edit());
    const cancelled = within(await dialog("Sentinel rule 1, version 3"));
    await userEvent.click(cancelled.getByRole("button", { name: "Cancel" }));
    await closed();
    await userEvent.click(edit());
    const fresh = within(await dialog("Sentinel rule 1, version 4"));
    await userEvent.click(fresh.getByRole("button", { name: "Save rule" }));
    await waitFor(() =>
      expect(sent.at(-1)).toEqual(
        expect.objectContaining({ rule_id: rule(1).rule_id, base_version: 4 }),
      ),
    );
  },
};

/** A save over a version saved since is refused with why, in the dialog, which stays open (R1-6). */
export const EditRefusedAsChanged: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/permission-rules$/,
      (_r, body) => {
        sent.push(body);
        return json(
          422,
          failure(
            "permission-rule-changed",
            "Version 3 of Sentinel rule 1 was saved after the version you edited. Your changes were not saved.",
          ),
        );
      },
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    const form = await saveRuleOne(canvas, userEvent);
    await waitFor(() => expect(sent).toEqual([expect.objectContaining({ base_version: 2 })]));
    await expect(
      await form.findByText(/Version 3 of Sentinel rule 1 was saved after the version you edited/),
    ).toBeVisible();
    await expect(form.getByRole("button", { name: "Save rule" })).toBeVisible();
  },
};

/** A project administrator sets their Project's modes and rules; the organization's are read only. */
export const ProjectAdministrator: Story = {
  parameters: {
    queries: queries({ reader: projectAdministrator(), projects: projectsQuery(grants) }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("combobox", { name: "Modes for" })).toBeNull();
    await expect(canvas.getByRole("combobox", { name: "Mode for MCP clients" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /Edit Sentinel rule 1/ })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Actions for Sentinel rule 1" })).toBeNull();
    await expect(
      canvas.getByRole("button", { name: "Actions for Sentinel comments are drafted" }),
    ).toBeInTheDocument();
  },
};

/**
 * On a phone the rows stack, each control full width at the touch size, under the page's title;
 * the sections are the sidebar's sheet and the settings' index (SET-X2), and the page never scrolls
 * sideways.
 */
export const Phone: Story = {
  tags: ["touch"],
  globals: phone,
  parameters: { url: "/settings/permissions" },
  play: async ({ canvas }) => {
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
      document.documentElement.clientWidth,
    );
    await expect(canvas.getByRole("heading", { level: 1, name: "Permissions" })).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Rules" })).toBeVisible();
    // No hover on a phone: the row's menu shows at rest, at the touch size.
    const menu = canvas.getByRole("button", { name: "Actions for Sentinel rule 1" });
    await expect(menu).toBeVisible();
    await expect(menu.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  },
};
