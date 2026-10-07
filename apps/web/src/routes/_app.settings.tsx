import { buttonVariants } from "@ofrecord/ui/components/button";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { PageHeader } from "@/components/shell/page-header";
import { administers, useSession } from "@/lib/session";

/** The settings, open to whoever administers anything; each section lays itself out (SettingsLayout). */
export const Route = createFileRoute("/_app/settings")({ component: Settings });

function Settings() {
  return administers(useSession()) ? (
    <Outlet />
  ) : (
    <>
      <PageHeader crumbs={[{ label: "Settings" }]} />
      <div className="flex flex-1 p-6">
        <NotHere
          title="Settings are for administrators"
          action={
            <Link to="/work" className={buttonVariants({ variant: "outline", touch: true })}>
              Back to my work
            </Link>
          }
        />
      </div>
    </>
  );
}
