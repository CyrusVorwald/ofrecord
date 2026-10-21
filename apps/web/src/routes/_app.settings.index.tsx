import { createFileRoute, redirect } from "@tanstack/react-router";
import { firstSection } from "@/lib/settings-sections";

/** The settings open on the first section the reader sees. */
export const Route = createFileRoute("/_app/settings/")({
  beforeLoad: ({ context: { session } }) => {
    throw redirect({ to: firstSection(session), replace: true });
  },
});
