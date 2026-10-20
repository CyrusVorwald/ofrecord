import { contextProviderWords, contextSourceWords } from "@ofrecord/schemas/context";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { ListGroup } from "@/components/list-rows";
import { apiFetch, type Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";
import { AccountRow } from "./account-row";
import { SettingsLayout } from "./settings-layout";

type Account = Output<"list-context-accounts">["items"][number];

export const contextAccounts = () =>
  queryOptions({
    queryKey: keys.contextAccounts(),
    queryFn: ({ signal }) => apiFetch("list-context-accounts", {}, { signal }),
  });

/** What the provider's return said, by the address it came back to. */
const returnWords: Record<string, string> = {
  connected: "Your account is connected.",
  expired: "That sign-in has expired or is not yours. Choose Connect again.",
};

const providerName = (p: string) =>
  contextProviderWords[p as keyof typeof contextProviderWords] ?? p;
const appsIn = (apps: string[]) =>
  apps.map((a) => contextSourceWords[a as keyof typeof contextSourceWords] ?? a).join(", ");

/**
 * Connected accounts (ADR 0014, section 7; docs/client-architecture.md, Settings): the reader's own
 * accounts OfRecord searches and reads as them, read only, such as Microsoft 365 for their mail,
 * Teams, SharePoint, and OneDrive. Each app's own permissions decide what they find; OfRecord keeps
 * only what they attach to a case.
 */
export function ConnectedAccountsPage({ returned }: { returned?: string | undefined }) {
  const { items } = useSuspenseQuery(contextAccounts()).data;
  return (
    <SettingsLayout section="Connected accounts">
      <p className="text-sm text-pretty text-muted-foreground">
        Read only. A case searches these as you, and keeps only what you attach.
      </p>
      {returned && returnWords[returned] && (
        <p role="status" className="text-sm">
          {returnWords[returned]}
        </p>
      )}
      {items.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">
          This deployment offers no account to connect.
        </p>
      ) : (
        <ListGroup name="Accounts" layout="plain">
          {items.map((a) => (
            <ProviderRow key={a.provider} account={a} />
          ))}
        </ListGroup>
      )}
    </SettingsLayout>
  );
}

function ProviderRow({ account }: { account: Account }) {
  const disconnect = useWrite("disconnect-context-account", {
    invalidates: [keys.contextAccounts()],
  });
  return (
    <AccountRow
      name={`${providerName(account.provider)} account`}
      detail={`Not connected · ${appsIn(account.apps)}`}
      account={account.account}
      connectedAt={account.connected_at}
      available={account.available}
      authorizeUrl={async () =>
        (await apiFetch("connect-context-account", { provider: account.provider })).authorize_url
      }
      disconnect={{
        run: (done) => disconnect.mutate({ provider: account.provider }, { onSuccess: done }),
        pending: disconnect.isPending,
        error: disconnect.error,
      }}
    />
  );
}
