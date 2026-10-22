import appCss from "@ofrecord/ui/globals.css?url";
import { cn } from "@ofrecord/ui/lib/utils";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Link,
  Outlet,
  ScriptOnce,
  Scripts,
} from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { PageLoading } from "@/components/page-loading";
import { textLink } from "@/components/tab-link";
import { sessionOptions } from "@/lib/session";
import { useDocumentTitle } from "@/lib/title";

/**
 * Whether a match is the one a not-found is drawn for: the router marks it `_notFound`, a field
 * its types leave out, or its status says so.
 */
const isNotFound = (match: { status: string }) =>
  match.status === "notFound" || (match as { _notFound?: boolean })._notFound === true;

/** The document the server renders for every page; signed-in pages render in the browser. */
export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: ({ matches }) => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      // An address no route serves is titled for what it is from the server's first answer on.
      { title: matches.some(isNotFound) ? "Not found" : "OfRecord" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  notFoundComponent: RootNotFound,
  shellComponent: RootDocument,
  component: RootLayout,
});

// The shell's code, loaded only for a reader found signed in, so a page outside the app stays small.
const SignedInNotFound = lazy(() =>
  import("@/components/shell/app-layout").then((m) => ({ default: m.SignedInNotFound })),
);

/**
 * An address no route serves, answered 404 by the server and titled "Not found". While the browser
 * asks whether the reader is signed in, the loading bar, as any signed-in page shows first; then
 * Not found in the shell, as every signed-in page is, or for a reader with no session, a bare page.
 */
function RootNotFound() {
  const queryClient = useQueryClient();
  const [reader, setReader] = useState<"asking" | "signed-in" | "signed-out">("asking");
  useDocumentTitle("Not found");
  useEffect(() => {
    queryClient.fetchQuery({ ...sessionOptions, retry: false }).then(
      () => setReader("signed-in"),
      () => setReader("signed-out"),
    );
  }, [queryClient]);
  if (reader === "asking") return <PageLoading />;
  if (reader === "signed-in") {
    return (
      <Suspense fallback={<PageLoading />}>
        <SignedInNotFound />
      </Suspense>
    );
  }
  return (
    <main className="mx-auto flex max-w-md flex-col gap-2 p-6 pt-16 text-sm">
      <h1 className="text-base font-medium">Not found</h1>
      <p className="text-muted-foreground">There is no page at this address.</p>
      {/* The Inbox, which sends a reader with no session to sign in first. */}
      <Link to="/" className={cn(textLink, "self-start")}>
        Go to inbox
      </Link>
    </main>
  );
}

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
    <html
      lang="en"
      suppressHydrationWarning
      // A bar held at the foot of a phone's screen (the case's Decide bar) never hides what has
      // focus: focus and scrolling into view stop above it (WCAG 2.2, 2.4.11; CAS-X2).
      className="max-md:has-data-sticky-bar:scroll-pb-24"
    >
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
