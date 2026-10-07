import appCss from "@ofrecord/ui/globals.css?url";
import { cn } from "@ofrecord/ui/lib/utils";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Link,
  Outlet,
  ScriptOnce,
  Scripts,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { textLink } from "@/components/tab-link";

/** The document the server renders for every page; signed-in pages render in the browser. */
export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "OfRecord" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  notFoundComponent: () => (
    <main className="mx-auto flex max-w-md flex-col gap-2 p-6 pt-16 text-sm">
      <h1 className="text-base font-medium">Not found</h1>
      <p className="text-muted-foreground">There is no page at this address.</p>
      {/* My work, or signing in first for a reader with no session. */}
      <Link to="/" className={cn(textLink, "self-start")}>
        Go to my work
      </Link>
    </main>
  ),
  shellComponent: RootDocument,
  component: RootLayout,
});

function RootLayout() {
  // An effect runs only once React has hydrated the page, so this says the scripts ran; the browser
  // tests read it to prove the Content Security Policy let them.
  useEffect(() => {
    document.documentElement.dataset.hydrated = "true";
  }, []);
  return <Outlet />;
}

/**
 * Dark mode follows the operating system's setting, before the first paint and as it changes. The
 * tokens hang on the `dark` class, which Storybook's theme toggle sets too.
 */
// In a block, so its names are not globals.
const followColorScheme = `{const m=matchMedia("(prefers-color-scheme: dark)"),s=()=>document.documentElement.classList.toggle("dark",m.matches);s();m.addEventListener("change",s)}`;

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    // The class is the script's, set before React hydrates.
    <html lang="en" suppressHydrationWarning>
      <head>
        <ScriptOnce>{followColorScheme}</ScriptOnce>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
