import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarInput,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@ofrecord/ui/components/sidebar";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute, useNavigate } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { ListGroup, ListRow } from "@/components/list-rows";
import { PageHeader } from "@/components/shell/page-header";
import { useNativeMeetings } from "@/lib/meetings";
import { isMember, type Session, useSession } from "@/lib/session";
import {
  firstSection,
  isAccount,
  SETTINGS_SECTIONS,
  type SettingsSection,
  sectionsFor,
} from "@/lib/settings-sections";
import { webhookList } from "@/lib/tables";
import { isFailing } from "@/lib/webhook-health";

/** Whether a section answers what was typed: its label or one of its keywords holds every word. */
export const sectionMatches = (section: SettingsSection, typed: string): boolean => {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const said = [section, ...SETTINGS_SECTIONS[section].keywords].join(" ").toLowerCase();
  return words.every((word) => said.includes(word));
};

/** The sections the reader sees, in the two groups the navigation lists, those not matching `typed` left out. */
export function settingsGroups(session: Session, native: boolean, typed = "") {
  const shown = sectionsFor(session, native).filter((s) => sectionMatches(s, typed));
  return [
    { label: "Organization", sections: shown.filter((s) => !isAccount(s, session)) },
    { label: "Your account", sections: shown.filter((s) => isAccount(s, session)) },
  ].filter((group) => group.sections.length > 0);
}

/** How many of the reader's webhooks are failing, beside Webhooks (wave 7, SA-7). */
function useFailingWebhooks(session: Session) {
  return (useQuery({ ...webhookList, enabled: isMember(session) }).data?.items ?? []).filter(
    isFailing,
  ).length;
}

/**
 * The settings' navigation in the sidebar's place while Settings is open (wave 7, SA-13), as
 * Linear's settings replace the app's sidebar: Back to app, to the page the reader left, then a
 * field that narrows the sections as it is typed in, Enter opening the first, then the
 * organization's sections and the reader's own. On a phone it is the sheet the header opens.
 */
export function SettingsNav({ back }: { back: string }) {
  const session = useSession();
  const native = useNativeMeetings();
  const navigate = useNavigate();
  const matchRoute = useMatchRoute();
  const { setOpenMobile } = useSidebar();
  const failing = useFailingWebhooks(session);
  const [typed, setTyped] = useState("");
  const id = useId();
  const groups = settingsGroups(session, native, typed);
  // Enter opens the first section named by what was typed, else the first a keyword found.
  const found = groups.flatMap((g) => g.sections);
  const first = found.find((s) => s.toLowerCase().includes(typed.trim().toLowerCase())) ?? found[0];
  const close = () => setOpenMobile(false);
  return (
    <nav aria-label="Settings" className="flex flex-col gap-1">
      <div className="flex flex-col gap-2 p-2">
        <SidebarMenuButton
          render={<a href={back} />}
          onClick={(event) => {
            event.preventDefault();
            close();
            void navigate({ href: back });
          }}
          className="text-muted-foreground pointer-coarse:h-11"
        >
          <ChevronLeftIcon aria-hidden />
          Back to app
        </SidebarMenuButton>
        <label htmlFor={`${id}-search`} className="sr-only">
          Search settings
        </label>
        <SidebarInput
          id={`${id}-search`}
          type="search"
          placeholder="Search settings"
          autoComplete="off"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && typed) {
              event.stopPropagation();
              setTyped("");
            }
            if (event.key !== "Enter" || !first) return;
            event.preventDefault();
            setTyped("");
            close();
            void navigate({ to: SETTINGS_SECTIONS[first].path });
          }}
          className="pointer-coarse:h-11"
        />
      </div>
      {groups.length === 0 && (
        <p role="status" className="px-4 py-2 text-sm text-muted-foreground">
          No settings match.
        </p>
      )}
      {groups.map((group) => (
        <SidebarGroup key={group.label} className="py-1">
          <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
          <SidebarMenu>
            {group.sections.map((section) => {
              const to = SETTINGS_SECTIONS[section].path;
              return (
                <SidebarMenuItem key={section}>
                  <SidebarMenuButton
                    render={<Link to={to} />}
                    isActive={!!matchRoute({ to, fuzzy: true })}
                    onClick={close}
                    className="pointer-coarse:h-11"
                  >
                    {section}
                  </SidebarMenuButton>
                  {section === "Webhooks" && failing > 0 && (
                    <SidebarMenuBadge className="pointer-coarse:top-3!">
                      {failing}
                      <span className="sr-only"> failing</span>
                    </SidebarMenuBadge>
                  )}
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
      ))}
    </nav>
  );
}

/**
 * `/settings` on a phone (wave 7, SET-X2): every section the reader sees as a list, in its two
 * groups, each with its one line, as Linear's mobile settings open on their index, so none hides off
 * screen. From 768 px the first section opens instead, its navigation beside it.
 */
export function SettingsIndex() {
  const session = useSession();
  const native = useNativeMeetings();
  const wide = !useIsMobile();
  const navigate = useNavigate();
  useEffect(() => {
    if (wide) void navigate({ to: firstSection(session), replace: true });
  }, [wide, navigate, session]);
  return (
    <>
      <PageHeader crumbs={[{ label: "Settings" }]} />
      <div className="flex flex-col gap-6 px-4 py-6">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        {settingsGroups(session, native).map((group) => (
          <div key={group.label} className="flex flex-col gap-1">
            <ListGroup name={group.label} titled layout="plain">
              {group.sections.map((section) => (
                <li key={section}>
                  <ListRow
                    layout="plain"
                    render={<Link to={SETTINGS_SECTIONS[section].path} />}
                    className="flex-nowrap min-h-11"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium">{section}</span>
                      <span className="text-xs text-muted-foreground">
                        {SETTINGS_SECTIONS[section].description}
                      </span>
                    </span>
                    <ChevronRightIcon
                      aria-hidden
                      className="ml-auto size-4 shrink-0 text-muted-foreground"
                    />
                  </ListRow>
                </li>
              ))}
            </ListGroup>
          </div>
        ))}
      </div>
    </>
  );
}
