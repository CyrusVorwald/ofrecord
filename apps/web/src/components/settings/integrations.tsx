import { buttonVariants } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ListGroup, ListRow } from "@/components/list-rows";
import { textLink } from "@/components/tab-link";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { type IntegrationRow, integrationRows } from "@/lib/integrations";
import { chatIdentitiesOptions, chatWorkspacesOptions } from "@/lib/notifications";
import { installationList, organizationSettingsOptions, webhookList } from "@/lib/tables";
import { contextAccounts } from "./connected-accounts";
import { oauthClientList } from "./permissions";
import { SettingsLayout } from "./settings-layout";

const rowId = (id: string) => `integration-${id}`;

/** What Slack's returns to the directory said, by the address they came back to (wave 7, slice C). */
const returnWords: Record<string, string> = {
  added: "OfRecord is in your Slack workspace.",
  connected: "Your Slack account is connected. Cards that need you now come to Slack.",
  cancelled: "Cancelled in Slack. Nothing changed.",
};

/**
 * Every integration in one directory (wave 7, SA-5), as Linear's Integrations page and Claude's
 * Connectors table list theirs: one row each, its name, what it does, its state, and one action
 * opening the section that manages it. Ownership stays where it was: a webhook is still its
 * member's, a connected account its person's (ADR 0014).
 */
export function IntegrationsPage({
  slack: returned,
}: {
  /** How a Slack trip started here came back: `added`, `connected`, or `cancelled`. */
  slack?: string | undefined;
}) {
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
      {returned && returnWords[returned] && (
        <p role="status" className="text-sm">
          {returnWords[returned]}
        </p>
      )}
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
                {row.follow && (
                  <span className="text-sm text-pretty">
                    {row.follow.text}{" "}
                    {/* A full page to Slack and back, as the row's own Add is. */}
                    <a href={row.follow.href} className={textLink}>
                      {row.follow.action}
                    </a>
                  </span>
                )}
              </span>
              <RowAction row={row} />
            </ListRow>
          </li>
        ))}
      </ListGroup>
    </SettingsLayout>
  );
}

/**
 * A row's one action: the provider's consent at once, a full page there and back, never a fetch;
 * or the section that manages it, opened at that section.
 */
function RowAction({ row }: { row: IntegrationRow }) {
  const shared = {
    id: `${rowId(row.id)}-action`,
    tabIndex: -1,
    "aria-label": `${row.action} ${row.name}`,
    className: buttonVariants({ variant: "outline", size: "sm", touch: true }),
  };
  if (row.href)
    return (
      <a href={row.href} {...shared}>
        {row.action}
      </a>
    );
  return (
    <Link to={row.to} {...(row.hash ? { hash: row.hash } : {})} {...shared}>
      {row.action}
    </Link>
  );
}
