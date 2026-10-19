import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@ofrecord/ui/components/sidebar";
import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute, useSearch } from "@tanstack/react-router";
import { LayersIcon } from "lucide-react";
import { favouriteViews } from "@/lib/follows";

/**
 * The reader's favourite Views in the sidebar (docs/client-architecture.md, Favorites and
 * subscriptions), as Linear's Favorites section: each by name, with its Project's where the reader
 * has several, opening its list; nothing while there are none.
 */
export function FavouriteViews({ projectCount }: { projectCount: number }) {
  const items = useQuery(favouriteViews).data?.items ?? [];
  const { setOpenMobile } = useSidebar();
  const matchRoute = useMatchRoute();
  const view = useSearch({ strict: false, select: (s: { view?: unknown }) => s.view });
  if (items.length === 0) return null;
  return (
    <SidebarGroup>
      <SidebarGroupLabel>Favorites</SidebarGroupLabel>
      <SidebarMenu aria-label="Favorites">
        {items.map((f) => {
          const params = { projectSlug: f.project_slug };
          const cases = f.target === "cases" || !f.object_slug;
          const shown =
            view === f.view_id &&
            !!matchRoute({
              to: cases
                ? "/projects/$projectSlug/cases"
                : "/projects/$projectSlug/objects/$objectSlug",
              params: cases ? params : { ...params, objectSlug: f.object_slug ?? "" },
              fuzzy: true,
            });
          return (
            <SidebarMenuItem key={f.view_id}>
              <SidebarMenuButton
                render={
                  cases ? (
                    <Link
                      to="/projects/$projectSlug/cases"
                      params={params}
                      search={{ view: f.view_id }}
                    />
                  ) : (
                    <Link
                      to="/projects/$projectSlug/objects/$objectSlug"
                      params={{ ...params, objectSlug: f.object_slug ?? "" }}
                      search={{ view: f.view_id }}
                    />
                  )
                }
                isActive={shown}
                onClick={() => setOpenMobile(false)}
                className="max-md:h-11"
              >
                <LayersIcon aria-hidden />
                <span className="truncate">{f.name}</span>
                {projectCount > 1 && (
                  <span className="ml-auto truncate text-xs text-muted-foreground">
                    {f.project_name}
                  </span>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}
