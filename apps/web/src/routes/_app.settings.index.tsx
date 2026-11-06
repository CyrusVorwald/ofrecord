import { md } from "@ofrecord/ui/hooks/use-media-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { SettingsIndex } from "@/components/shell/settings-nav";
import { firstSection } from "@/lib/settings-sections";

/**
 * The settings: from 768 px the first section the reader sees; on a phone the list of every section
 * (wave 7, SET-X2). Rendered on the server, the list decides once it knows the width.
 */
export const Route = createFileRoute("/_app/settings/")({
  beforeLoad: ({ context: { session } }) => {
    if (typeof window !== "undefined" && window.matchMedia(md).matches)
      throw redirect({ to: firstSection(session), replace: true });
  },
  component: SettingsIndex,
});
