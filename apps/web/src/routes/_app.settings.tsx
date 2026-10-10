import { createFileRoute } from "@tanstack/react-router";
import { SettingsArea } from "@/components/settings/settings-layout";

/** The settings, each section to whoever sees it; each section lays itself out (SettingsLayout). */
export const Route = createFileRoute("/_app/settings")({ component: SettingsArea });
