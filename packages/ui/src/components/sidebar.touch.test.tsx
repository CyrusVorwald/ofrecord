import { act } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../testing/render.tsx";
import { Sidebar, SidebarProvider, SidebarTrigger } from "./sidebar.tsx";

/** Opens the phone's sidebar with its trigger and returns the dialog it opens. */
async function openOnPhone(sidebar: React.ReactNode) {
  await render(
    <SidebarProvider>
      {sidebar}
      <SidebarTrigger />
    </SidebarProvider>,
  );
  const trigger = document.querySelector<HTMLButtonElement>("[data-sidebar=trigger]");
  expect(trigger?.textContent).toBe("Toggle sidebar");
  await act(async () => trigger?.click());
  const dialog = document.querySelector<HTMLElement>("[role=dialog]");
  const name = document.getElementById(dialog?.getAttribute("aria-labelledby") ?? "");
  return { dialog, name: name?.textContent };
}

describe("the sidebar on a phone", () => {
  it("is a dialog named by its label, Sidebar unless the caller names it, with no description", async () => {
    const shown = await openOnPhone(<Sidebar>Places</Sidebar>);
    expect(shown.name).toBe("Sidebar");
    expect(shown.dialog?.hasAttribute("aria-describedby")).toBe(false);
  });

  it("takes the caller's name", async () => {
    expect((await openOnPhone(<Sidebar label="Navigation">Places</Sidebar>)).name).toBe(
      "Navigation",
    );
  });
});
