import { createFileRoute, redirect } from "@tanstack/react-router";
import { firstSection } from "@/components/settings/settings-layout";

/** The settings open on the first section the reader sees. */
export const Route = createFileRoute("/_app/settings/")({
  beforeLoad: ({ context: { session } }) => {
    throw redirect({ to: firstSection(session), replace: true });
  },
});
