import "@ofrecord/ui/globals.css";
import { TooltipProvider } from "@ofrecord/ui/components/tooltip";
import type { Decorator, Preview } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { configure } from "storybook/test";
import { TIP_DELAY_MS } from "../src/components/key-tip";
import { forgetRecents } from "../src/components/shell/command-palette";
import { loadChecks, loadValueChecks, retryTransient } from "../src/lib/api";
import { hold } from "../src/lib/replica";
import { takeSeeds } from "../src/testing/stories";
import { refuseBrokenReferences } from "./axe-references";

// A story's waits allow 5 s, as its file runs in Chromium beside the other test projects' workers.
configure({ asyncUtilTimeout: 5000 });

/**
 * Every answer is parsed by its contract in development (`apiFetch`), which loads all of
 * `@ofrecord/schemas` the first time, hundreds of modules: a second when the machine is idle, and
 * past a story's waits when the build and the type check run beside the tests. Loaded before the
 * story renders, it is paid once per file, inside the test's own budget, not inside a wait.
 */
const contractsLoaded = async () => {
  await import("@ofrecord/schemas");
  // And the checks a write is refused by in the browser, as an idle page loads them.
  await Promise.all([loadChecks(), loadValueChecks()]);
  return {};
};

const withTheme: Decorator = (Story, { globals, parameters }) => {
  document.documentElement.classList.toggle("dark", globals.theme === "dark");
  // Instants read in the reader's zone; a story pins it, UTC unless it names one (`timeZone`).
  document.documentElement.dataset.timeZone = parameters.timeZone ?? "UTC";
  return <Story />;
};

/** A cache and a router of their own for each story, so links resolve and reads can be seeded. */
const withApp: Decorator = (Story, { parameters }) => {
  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: retryTransient } },
    });
    for (const [key, data, stored] of parameters.queries ?? []) {
      client.setQueryData(key, data);
      // A list the store replicates is held there too, as its read would hold it.
      if (stored)
        hold(
          client,
          key,
          stored.model,
          data.items.map((row: { id: string }) => ({ id: row.id, data: row })),
          "1",
          { scope: stored.scope },
        );
    }
    // What a story's `beforeEach` kept for its reader, as a draft on the server (AU-11).
    for (const [key, data] of takeSeeds()) client.setQueryData(key, data);
    return client;
  });
  const [router] = useState(() =>
    createRouter({
      routeTree: createRootRoute({ component: Story }),
      history: createMemoryHistory({ initialEntries: [parameters.url ?? "/"] }),
    }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delay={TIP_DELAY_MS}>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>
  );
};

const preview: Preview = {
  decorators: [withApp, withTheme],
  loaders: [contractsLoaded],
  // The palette's recent choices last as long as the tab; each story is a new one.
  beforeEach: forgetRecents,
  // axe passes an id reference that names nothing as incomplete; each story refuses one, in its
  // layers too, which sit outside the canvas (`axe-references.ts`).
  afterEach: async ({ canvasElement, parameters }) => {
    if (parameters.a11y?.test !== "off")
      await refuseBrokenReferences(canvasElement.ownerDocument.body);
  },
  globalTypes: {
    theme: {
      description: "Colour theme",
      toolbar: { title: "Theme", icon: "mirror", items: ["light", "dark"], dynamicTitle: true },
    },
  },
  initialGlobals: { theme: "light" },
  parameters: {
    // Every story is checked with axe, and a violation fails its test. Base UI's focus guards are
    // left out, as the browser tests' scan leaves them out (DECISIONS.md, The page scan leaves out
    // Base UI's focus guards): a popup's closing frames can leave them in the page after the popup
    // has gone, where axe's aria-hidden-focus fails them, though they only pass focus on.
    a11y: { test: "error", context: { exclude: ["[data-base-ui-focus-guard]"] } },
    viewport: {
      options: {
        phone: {
          name: "Phone, 390 px",
          styles: { width: "390px", height: "844px" },
          type: "mobile",
        },
        tablet: {
          name: "Tablet, 1024 px",
          styles: { width: "1024px", height: "768px" },
          type: "tablet",
        },
        wide: {
          name: "Desktop, 1280 px",
          styles: { width: "1280px", height: "800px" },
          type: "desktop",
        },
        desktop: {
          name: "Desktop, 1440 px",
          styles: { width: "1440px", height: "900px" },
          type: "desktop",
        },
      },
    },
  },
};
export default preview;
