import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { focus, render } from "../testing/render.tsx";
import { Sidebar, SidebarProvider } from "./sidebar.tsx";

// Wide enough that the sidebar is a column beside the page, not a phone's sheet (768 px and up).
beforeEach(async () => {
  await page.viewport(1024, 768);
});

describe("the sidebar from 768 px", () => {
  it("folded off the canvas, its links are inert and out of the tab order", async () => {
    await render(
      <SidebarProvider defaultOpen={false}>
        <button type="button">Before</button>
        <Sidebar>
          <a href="/inside">Inside</a>
        </Sidebar>
        <button type="button">After</button>
      </SidebarProvider>,
    );
    const link = document.querySelector<HTMLAnchorElement>("a[href='/inside']");
    expect(link?.closest("[inert]")?.getAttribute("data-slot")).toBe("sidebar-container");
    await focus(document.querySelector<HTMLButtonElement>("button"));
    await act(async () => userEvent.tab());
    expect(document.activeElement?.textContent).toBe("After");
  });

  it("open, its links are in the tab order", async () => {
    await render(
      <SidebarProvider defaultOpen>
        <Sidebar>
          <a href="/inside">Inside</a>
        </Sidebar>
      </SidebarProvider>,
    );
    const link = document.querySelector<HTMLAnchorElement>("a[href='/inside']");
    expect(link?.closest("[inert]")).toBeNull();
    await focus(link);
    expect(document.activeElement).toBe(link);
  });
});
