import { Button } from "@ofrecord/ui/components/button";
import { useId, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { ListRow } from "@/components/list-rows";
import { formatDate } from "@/lib/format";
import { useOfflineReason } from "./settings-layout";

/**
 * One of the reader's own read-only accounts (a calendar, or an account OfRecord searches and
 * reads as them): its name, which account is connected and since when, and Connect, which sends
 * the browser to the provider, or Disconnect, asked first in a dialog.
 */
export function AccountRow({
  name,
  detail,
  account,
  connectedAt,
  available,
  authorizeUrl,
  disconnect,
  serves,
  adds = [],
}: {
  name: string;
  /** What it serves, below the name when nothing is connected. */
  detail?: string;
  account: string | null;
  connectedAt: string | null;
  available: boolean;
  /** Asks the server where the provider's sign-in is. */
  authorizeUrl: () => Promise<string>;
  disconnect: { run: (done: () => void) => void; pending: boolean; error: Error | null };
  /** The apps a connected grant serves, after the account. */
  serves?: string | undefined;
  /** Apps not granted yet, each added from the row's menu when the person first wants it. */
  adds?: { label: string; authorizeUrl: () => Promise<string> }[];
}) {
  const offline = useOfflineReason();
  const [confirming, setConfirming] = useState(false);
  const menuId = useId();
  const [error, setError] = useState<Error | null>(null);
  const connect = async (url = authorizeUrl) => {
    setError(null);
    try {
      window.location.assign(await url());
    } catch (e) {
      setError(e as Error);
    }
  };
  return (
    <ListRow layout="plain" render={<li />} className="group/row flex-col items-stretch gap-2">
      <div className="flex w-full items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="font-medium">{name}</span>
          <span className="block text-sm text-muted-foreground">
            {account
              ? `${account}${serves ? ` · ${serves}` : ""} · Connected ${formatDate(connectedAt ?? "")}`
              : (detail ?? "Not connected")}
          </span>
        </span>
        {account ? (
          <ActionsMenu
            id={menuId}
            label={`Actions for ${name}`}
            onRow
            actions={[
              ...adds.map((a) => ({ label: a.label, run: () => void connect(a.authorizeUrl) })),
              {
                label: "Disconnect",
                run: () => setConfirming(true),
                opens: true,
                destructive: true,
              },
            ]}
          />
        ) : (
          available && (
            <Button
              size="sm"
              variant="outline"
              touch
              disabled={offline !== undefined}
              onClick={() => void connect()}
            >
              Connect
            </Button>
          )
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        title={`Disconnect your ${name}?`}
        text="OfRecord forgets its access at once. Connect it again to use it."
        action="Disconnect"
        pending={disconnect.pending}
        error={disconnect.error}
        describedBy={offline}
        // Disconnected, the menu is gone: focus goes to the page's content.
        finalFocus={() => document.getElementById(menuId)}
        onConfirm={() => disconnect.run(() => setConfirming(false))}
        onCancel={() => setConfirming(false)}
      />
      {error && <ErrorMessage error={error} />}
    </ListRow>
  );
}
