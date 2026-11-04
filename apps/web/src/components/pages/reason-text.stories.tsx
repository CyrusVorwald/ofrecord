import { writeCitation } from "@ofrecord/schemas/page-text";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { expect, waitFor, within } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import { CASE_ID, caseQueries, mockApi, PROJECT_ID } from "@/testing/stories";
import { ReasonText } from "./reason-text";

const POLICY = "0190a000-0000-7000-8000-00000000f101";
const reason = `Short of ${writeCitation("Procurement policy, version 3", {
  target_kind: "policy_version",
  target_id: POLICY,
  target_version: 3,
  target_block_id: null,
  target_start: null,
  target_end: null,
})}, so rejected.`;

/** The reason on a case's page, as the app routes it, so a citation is read under that case. */
function OnACase({ text }: { text: string }) {
  const [router] = useState(() => {
    const root = createRootRoute();
    const app = createRoute({ getParentRoute: () => root, id: "_app" });
    const project = createRoute({
      getParentRoute: () => app,
      path: "projects/$projectSlug",
      beforeLoad: () => ({ project: { id: PROJECT_ID } }),
    });
    const onCase = createRoute({
      getParentRoute: () => project,
      path: "cases/$caseId",
      component: () => (
        <p>
          <ReasonText text={text} />
        </p>
      ),
    });
    return createRouter({
      routeTree: root.addChildren([app.addChildren([project.addChildren([onCase])])]),
      history: createMemoryHistory({ initialEntries: [`/projects/purchasing/cases/${CASE_ID}`] }),
    });
  });
  return <RouterProvider router={router} />;
}

const meta = {
  title: "Pages/Reason text",
  component: OnACase,
  args: { text: reason },
  parameters: { queries: caseQueries() },
} satisfies Meta<typeof OnACase>;
export default meta;
type Story = StoryObj<typeof meta>;

const citation = async (canvasElement: HTMLElement) =>
  within(canvasElement).findByRole("button", { name: "Procurement policy, version 3" });

/**
 * Following a citation while the network fails says why beside the citation, anchored to it, as
 * any failed read is said, never in a toast.
 */
export const FollowCitationOffline: Story = {
  beforeEach: () => {
    mockApi([
      [/GET .*\/reference-targets\//, () => Promise.reject(new TypeError("Failed to fetch"))],
    ]);
  },
  play: async ({ canvasElement, userEvent }) => {
    await userEvent.click(await citation(canvasElement));
    const body = within(canvasElement.ownerDocument.body);
    // In the layer anchored to the citation, not a toast.
    const layer = await body.findByRole(
      "dialog",
      { name: "Open what this cites" },
      { timeout: 4000 },
    );
    await expect(within(layer).getByRole("alert")).toBeVisible();
    await expect(body.queryByText("Source unavailable")).toBeNull();
  },
};

/** A citation the reader can no longer read says so beside it, quietly, not in a toast. */
export const FollowCitationGone: Story = {
  beforeEach: () => {
    mockApi([
      [
        /GET .*\/reference-targets\//,
        // As the server answers a target gone or no longer the reader's.
        () => json(404, failure("not_found", "That was not found.")),
      ],
    ]);
  },
  play: async ({ canvasElement, userEvent }) => {
    const link = await citation(canvasElement);
    await userEvent.click(link);
    await waitFor(() =>
      expect(within(canvasElement).getByText("Source unavailable")).toBeVisible(),
    );
    await expect(link).toHaveAccessibleDescription("Source unavailable");
  },
};

/** A citation the reader may no longer read says the same, beside it. */
export const FollowCitationNotPermitted: Story = {
  beforeEach: () => {
    mockApi([
      [
        /GET .*\/reference-targets\//,
        () => json(403, failure("not_permitted", "Sentinel you may not read this.")),
      ],
    ]);
  },
  play: async ({ canvasElement, userEvent }) => {
    await userEvent.click(await citation(canvasElement));
    await waitFor(() =>
      expect(within(canvasElement).getByText("Source unavailable")).toBeVisible(),
    );
    await expect(within(canvasElement.ownerDocument.body).queryByRole("alert")).toBeNull();
  },
};

/** A citation of something with no page of its own says so beside it, and goes nowhere. */
export const FollowCitationNoPage: Story = {
  beforeEach: () => {
    mockApi([
      [
        /GET .*\/reference-targets\//,
        () =>
          json(200, {
            target_kind: "policy_version",
            target_id: POLICY,
            target_version: 3,
            target_block_id: null,
            label: "Procurement policy, version 3",
            detail: null,
            quotable: true,
            href: null,
            text: "Sentinel two written quotes.",
            moment: null,
          }),
      ],
    ]);
  },
  play: async ({ canvasElement, userEvent }) => {
    const link = await citation(canvasElement);
    await userEvent.click(link);
    await waitFor(() =>
      expect(within(canvasElement).getByText("This has no page of its own.")).toBeVisible(),
    );
    await expect(link).toHaveAccessibleDescription("This has no page of its own.");
  },
};
