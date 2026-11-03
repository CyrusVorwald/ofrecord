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
    await expect(await body.findByRole("alert", {}, { timeout: 4000 })).toBeVisible();
    await expect(body.queryByText("Source unavailable")).toBeNull();
  },
};

/** A citation the reader can no longer read says so beside it, quietly, not in a toast. */
export const FollowCitationGone: Story = {
  beforeEach: () => {
    mockApi([
      [
        /GET .*\/reference-targets\//,
        () => json(404, failure("not_found", "Sentinel no such policy version.")),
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
