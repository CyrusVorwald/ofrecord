import { buttonVariants } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ListGroup, ListRow } from "@/components/list-rows";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { integrationRows } from "@/lib/integrations";
import { chatIdentitiesOptions, chatWorkspacesOptions } from "@/lib/notifications";
import { installationList, organizationSettingsOptions, webhookList } from "@/lib/tables";
import { contextAccounts } from "./connected-accounts";
import { oauthClientList } from "./permissions";
import { SettingsLayout } from "./settings-layout";

const rowId = (id: string) => `integration-${id}`;

/**
 * Every integration in one directory (wave 7, SA-5), as Linear's Integrations page and Claude's
 * Connectors table list theirs: one row each, its name, what it does, its state, and one action
 * opening the section that manages it. Ownership stays where it was: a webhook is still its
 * member's, a connected account its person's (ADR 0014).
 */
export function IntegrationsPage() {
  const rows = integrationRows({
    identities: useQuery(chatIdentitiesOptions).data,
    workspaces: useQuery(chatWorkspacesOptions).data,
    settings: useQuery(organizationSettingsOptions).data,
    accounts: useQuery(contextAccounts()).data,
    clients: useQuery(oauthClientList).data,
    webhooks: useQuery(webhookList).data,
    apps: useQuery(installationList).data,
  });
  const { itemProps } = useListNavigation(
    rows.map((r) => r.id),
    (id) => document.getElementById(`${rowId(id)}-action`)?.click(),
    false,
    { primary: true },
  );
  return (
    <SettingsLayout section="Integrations">
      <p className="text-sm text-muted-foreground">
        What OfRecord is connected to, and where each is managed.
      </p>
      <ListGroup name="Integrations" layout="plain">
        {rows.map((row) => (
          <li key={row.id} className="flex flex-col">
            <ListRow
              layout="plain"
              id={rowId(row.id)}
              {...itemProps(row.id)}
              className="flex-col items-start gap-2 md:flex-row md:items-center md:gap-6"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">{row.name}</span>
                <span className="text-sm text-pretty text-muted-foreground">
                  {row.does}.{" "}
                  <span className={row.connected ? "text-foreground" : ""}>
                    {row.state ?? "Checking"}
                    {row.state && "."}
                  </span>
                </span>
              </span>
              <Link
                id={`${rowId(row.id)}-action`}
                to={row.to}
                tabIndex={-1}
                aria-label={`${row.action} ${row.name}`}
                className={buttonVariants({ variant: "outline", size: "sm", touch: true })}
              >
                {row.action}
              </Link>
            </ListRow>
          </li>
        ))}
      </ListGroup>
    </SettingsLayout>
  );
}
