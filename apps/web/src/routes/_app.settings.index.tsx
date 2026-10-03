import { createFileRoute, redirect } from "@tanstack/react-router";

/** The settings open on their first section. */
export const Route = createFileRoute("/_app/settings/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/members", replace: true });
  },
});
