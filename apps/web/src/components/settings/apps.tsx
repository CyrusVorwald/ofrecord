import type { AppManifest } from "@ofrecord/schemas";
import type { SensitiveReason } from "@ofrecord/schemas/lists";
import { operationTitle, sensitiveText } from "@ofrecord/schemas/operation-text";
import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { useForm, useStore } from "@tanstack/react-form";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useEffect, useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { type Fact, Facts } from "@/components/facts";
import { Check, TextareaField, useProblems } from "@/components/fields";
import { FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { Section } from "@/components/section";
import { PageHeading } from "@/components/shell/page-header";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { ApiError, type Output } from "@/lib/api";
import { counted, formatAge, formatDate, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/keys";
import type { FinalFocus } from "@/lib/layer-focus";
import { type Installation, installationList, projectList, useActorNames } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { DescribeApp, handOn, ManifestForm } from "./app-form";
import { LinkRowMenu } from "./link-row";
import { SecretDialog } from "./secret-once";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useAskedToOpen,
  useOfflineReason,
  useSectionAction,
} from "./settings-layout";

const invalidates = [keys.lists("installations")];

/** When an App was last used, as a row says it (parity P-B2, as GitHub's installations say). */
export const lastUsed = (at: string | null, now: Date = new Date()) => {
  if (!at) return "Not used yet";
  const age = formatAge(at, now);
  return age === "now" ? "Used just now" : `Used ${age} ago`;
};

/** What a row says under an App's name: its channel, its projects, its last use, and whether it waits. */
const standing = (a: Installation) =>
  [
    a.channel,
    counted(a.project_ids.length, "project"),
    ...(a.status === "active" ? [lastUsed(a.last_used_at)] : []),
    ...(a.status === "uninstalled" ? ["Uninstalled"] : []),
    ...(a.pending ? [`Version ${a.pending.version} is waiting for approval`] : []),
  ].join(" · ");

/**
 * Apps (ADR 0014; docs/client/settings.md, Settings): the Organization's installed Apps, each a
 * link to its own page, the uninstalled under their own heading; Install app in the header opens
 * the install, which asks for the App's manifest, then shows each Scope with its purpose before
 * anything is granted, as GitHub's install page does.
 */
export function AppsPage() {
  const all = useSuspenseQuery(installationList).data.items;
  const live = all.filter((a) => a.status === "active");
  const gone = all.filter((a) => a.status === "uninstalled");
  const [installing, setInstalling] = useAskedToOpen(true);
  useSectionAction("Apps", true, () => setInstalling(true));
  // A new round of the install once one is done or cancelled; Escape keeps what was pasted.
  const [round, setRound] = useState(0);
  const close = () => {
    setInstalling(false);
    setRound((r) => r + 1);
  };
  // The installed App's secrets, shown once in their own dialog once the install's has closed.
  const [installed, setInstalled] = useState<Installed | null>(null);
  const { itemProps } = useListNavigation(
    all.map((a) => a.id),
    undefined,
    false,
    { primary: true },
  );
  // The app uninstalled from its row's menu, whose row takes focus once drawn under Uninstalled.
  const [moved, setMoved] = useState<string>();
  const list = (apps: Installation[], label: string) => (
    <ListGroup name={label} layout="plain">
      {apps.map((a) => (
        <AppRow
          key={a.id}
          app={a}
          item={itemProps(a.id)}
          focused={moved === a.id}
          onMoved={setMoved}
        />
      ))}
    </ListGroup>
  );
  return (
    <SettingsLayout
      section="Apps"
      actions={
        // A layer over the list (review S8), Install app its trigger, which says it is open.
        <FormDialog
          open={installing}
          onOpenChange={setInstalling}
          title="Install an app"
          size="lg"
          trigger={
            <Button variant="outline" touch aria-keyshortcuts={SECTION_ACTION_KEY.aria}>
              <PlusIcon aria-hidden />
              Install app
            </Button>
          }
        >
          <InstallApp
            key={round}
            onClose={close}
            onInstalled={(made) => {
              close();
              setInstalled(made);
            }}
          />
        </FormDialog>
      }
    >
      <SecretDialog
        title={installed ? `${installed.name} is installed` : undefined}
        values={
          installed && [
            ["Client id", installed.client_id],
            ["Client secret", installed.client_secret],
            ["Signing secret", installed.signing_secret],
          ]
        }
        onDone={() => setInstalled(null)}
      />
      {all.length === 0 && <NotHere title="No apps installed" level={2} />}
      {live.length > 0 && list(live, "Installed apps")}
      {gone.length > 0 && <Section title="Uninstalled">{list(gone, "Uninstalled apps")}</Section>}
    </SettingsLayout>
  );
}

const appRowId = (id: string) => `app-${id}`;

/**
 * One App in the list, a link to its page, with its row menu (wave 7, SET-X1): Open, Uninstall
 * while it is active and the reader may, which asks first in the page's own dialog, and Copy link.
 */
function AppRow({
  app,
  item,
  focused,
  onMoved,
}: {
  app: Installation;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
  /** Uninstalled from its menu: the row takes focus where it is drawn again. */
  focused: boolean;
  onMoved: (id: string | undefined) => void;
}) {
  const [uninstalling, setUninstalling] = useState(false);
  const may = app.status === "active" && app.uninstalling !== null;
  const row = () => document.getElementById(appRowId(app.id));
  // Uninstalled from its menu, the row is drawn anew under Uninstalled and takes focus there.
  useEffect(() => {
    if (!focused || app.status !== "uninstalled") return;
    onMoved(undefined);
    document.getElementById(appRowId(app.id))?.focus();
  }, [focused, app.status, app.id, onMoved]);
  return (
    <LinkRowMenu
      label={app.name}
      href={`/settings/apps/${app.id}`}
      actions={
        may
          ? [
              {
                id: "uninstall",
                label: "Uninstall…",
                scope: "row",
                kind: "command",
                destructive: true,
                opens: true,
                run: () => setUninstalling(true),
              },
            ]
          : []
      }
    >
      <ListRow
        layout="plain"
        id={appRowId(app.id)}
        render={<Link to="/settings/apps/$installationId" params={{ installationId: app.id }} />}
        {...item}
        className={`flex-col items-start ${rowStandard.two}`}
      >
        {/* Cut short within the row, which lays its lines out at their own width (items-start). */}
        <span data-row-title className={`max-w-full min-w-0 truncate ${rowStandard.title}`}>
          {app.name}
        </span>
        <span className={`max-w-full min-w-0 truncate ${rowStandard.meta}`}>{standing(app)}</span>
      </ListRow>
      {may && (
        <UninstallApp
          app={app}
          open={uninstalling}
          onOpenChange={setUninstalling}
          // Back to the row, and to it again once it is drawn under Uninstalled.
          finalFocus={row}
          onUninstalled={() => onMoved(app.id)}
        />
      )}
    </LinkRowMenu>
  );
}

/**
 * Uninstall, asked first with what it stops (ADR 0014): its tokens stop working, its webhooks end
 * and the outside systems waiting on it are told, so the server confirms it, never undone; from
 * the App's page by its button, from the list by its row's menu.
 */
function UninstallApp({
  app,
  open,
  onOpenChange,
  trigger,
  finalFocus,
  onUninstalled,
}: {
  app: Installation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactElement;
  finalFocus?: FinalFocus;
  /** Once the server has it uninstalled, before the list is read again. */
  onUninstalled?: () => void;
}) {
  const offline = useOfflineReason();
  const uninstall = useWrite("uninstall-app", { invalidates });
  if (!app.uninstalling) return null;
  return (
    <ConfirmDialog
      open={open}
      trigger={trigger}
      onOpen={() => onOpenChange(true)}
      title={`Uninstall ${app.name}?`}
      text={app.uninstalling.confirmation}
      action="Uninstall"
      pending={uninstall.isPending}
      error={uninstall.error}
      describedBy={offline}
      finalFocus={finalFocus}
      onConfirm={() =>
        uninstall.mutate(
          { installation_id: app.id },
          {
            // The write reads the list again (`invalidates`); the row drawn anew there takes focus.
            onSuccess: () => {
              onUninstalled?.();
              onOpenChange(false);
            },
          },
        )
      }
      onCancel={() => {
        uninstall.reset();
        onOpenChange(false);
      }}
    />
  );
}

/** A manifest read from what was pasted, or the sentence that says it is not one. */
function readManifest(text: string): AppManifest | string {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as AppManifest;
  } catch {
    // Said below.
  }
  return "Paste the app's manifest as JSON.";
}

type Installed = Output<"install-app">;

/**
 * Installing: the manifest, then what the App asks for, each Scope with its purpose and a sensitive
 * one unticked until an administrator ticks it, where it sends, and the projects it sees; then the
 * secrets, once.
 */
function InstallApp({
  onClose,
  onInstalled,
}: {
  onClose: () => void;
  /** Installed: the dialog gives way to its secrets', shown once. */
  onInstalled: (installed: Installed) => void;
}) {
  const [manifest, setManifest] = useState<AppManifest | null>(null);
  // The manifest its maker gives first, as Slack approves the scopes an app asks for (SA-11).
  const [describing, setDescribing] = useState(false);
  // Install's refusal of a described manifest, which Describe shows at its fields.
  const [refused, setRefused] = useState<Error | null>(null);
  // Back starts the description afresh, as it always has; a refusal keeps it.
  const [round, setRound] = useState(0);
  return (
    <>
      {/* Kept while Consent shows, so a refusal finds what was typed. */}
      {describing && (
        <div hidden={!!manifest}>
          <DescribeApp
            key={round}
            refused={refused}
            onRead={(read) => {
              setRefused(null);
              setManifest(read);
            }}
            onPaste={() => {
              // A refusal is of what was described: turning to Paste leaves it behind.
              setRefused(null);
              setDescribing(false);
            }}
            onCancel={onClose}
          />
        </div>
      )}
      {!describing && !manifest && (
        <PasteManifest
          onRead={setManifest}
          onDescribe={() => setDescribing(true)}
          onCancel={onClose}
        />
      )}
      {manifest && (
        <Consent
          manifest={manifest}
          onBack={() => {
            setManifest(null);
            setRound((n) => n + 1);
          }}
          onRefused={
            describing
              ? (error) => {
                  setRefused(error);
                  setManifest(null);
                }
              : undefined
          }
          onInstalled={onInstalled}
        />
      )}
    </>
  );
}

/** Whether a refusal names a part of the manifest, which a described app's fields can show. */
const atManifest = (error: unknown) =>
  error instanceof ApiError && !!error.issues?.some((issue) => issue.path[0] === "manifest");

function PasteManifest({
  onRead,
  onDescribe,
  onCancel,
}: {
  onRead: (manifest: AppManifest) => void;
  onDescribe: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  // What was pasted, held by TanStack Form as every form is (final review I15); a paste that is not
  // a manifest is said at the field on Review, and the line clears as the field changes, as a
  // server's problem does (`useProblems`).
  const [problem, setProblem] = useState<string>();
  const form = useForm({
    defaultValues: { manifest: "" },
    onSubmit: ({ value }) => handOn(readManifest(value.manifest), setProblem, onRead),
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.handleSubmit();
  };
  return (
    <ManifestForm label="Install an app" onSubmit={submit}>
      <form.Field name="manifest">
        {(field) => (
          <TextareaField
            id={`${id}-manifest`}
            name="manifest"
            label="Manifest"
            description="The JSON the app's developer gives you. Nothing is granted until you review it."
            problem={problem}
            rows={8}
            className="font-mono"
            autoFocus
            value={field.state.value}
            onChange={(event) => {
              setProblem(undefined);
              field.handleChange(event.target.value);
            }}
          />
        )}
      </form.Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" touch>
          Review
        </Button>
        <Button variant="ghost" touch onClick={onDescribe}>
          Describe it by hand
        </Button>
        <Button variant="ghost" touch onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </ManifestForm>
  );
}

/** What the App asks for, granted only once Install is pressed. */
function Consent({
  manifest,
  onBack,
  onRefused,
  onInstalled,
}: {
  manifest: AppManifest;
  onBack: () => void;
  /** A described app's: a refusal at its manifest goes back to its fields. */
  onRefused?: ((error: Error) => void) | undefined;
  onInstalled: (installed: Installed) => void;
}) {
  const id = useId();
  const offline = useOfflineReason();
  const projects = useSuspenseQuery(projectList).data.items.filter((p) => !p.archived_at);
  const install = useWrite("install-app", { invalidates });
  // The projects and the sensitive operations ticked, held by TanStack Form (SET-X5).
  const form = useForm({
    defaultValues: {
      project_ids: projects.length === 1 ? projects.map((p) => p.id) : ([] as string[]),
      sensitive: [] as string[],
    },
    onSubmit: ({ value }) =>
      install.mutate(
        { manifest, ...value },
        {
          onSuccess: onInstalled,
          onError: (error) => {
            if (onRefused && atManifest(error)) onRefused(error);
          },
        },
      ),
  });
  const chosen = useStore(form.store, (state) => state.values.project_ids);
  const ticked = useStore(form.store, (state) => state.values.sensitive);
  const setChosen = (next: (was: string[]) => string[]) => form.setFieldValue("project_ids", next);
  const setTicked = (next: (was: string[]) => string[]) => form.setFieldValue("sensitive", next);
  const scopes = Array.isArray(manifest.scopes) ? manifest.scopes : [];
  const toggle = (list: string[], value: string, on: boolean) =>
    on ? [...list, value] : list.filter((v) => v !== value);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.handleSubmit();
  };
  const { problems, unshown } = useProblems(install.error, [["project_ids", `${id}-projects`]]);
  const projectsProblem = problems.project_ids;
  return (
    <form
      noValidate
      onSubmit={submit}
      aria-label={`Install ${manifest.name ?? "the app"}`}
      className="flex flex-col gap-5"
    >
      <div className="flex flex-col gap-1">
        <h2 className="font-medium">Install {manifest.name ?? "this app"}</h2>
        {(manifest.publisher || manifest.description) && (
          <p className="text-sm text-muted-foreground">
            {[manifest.publisher && `By ${manifest.publisher}.`, manifest.description]
              .filter(Boolean)
              .join(" ")}
          </p>
        )}
      </div>
      <Section title="It asks to">
        <ul className="flex flex-col gap-2 text-sm">
          {scopes.map((s, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: the app's scopes in its manifest's order, two of which may share a purpose
              key={i}
              className="flex flex-col gap-0.5"
            >
              <span>{s.purpose}</span>
              <ScopeName operation={s.operation ?? null} group={s.group ?? null} />
              {s.operation && sensitiveOf(s.operation) && (
                <Check
                  id={`${id}-tick-${i}`}
                  label={allowLabel(s.operation)}
                  checked={ticked.includes(s.operation)}
                  onChange={(on) => setTicked((t) => toggle(t, s.operation as string, on))}
                />
              )}
            </li>
          ))}
        </ul>
      </Section>
      {manifest.hosts && manifest.hosts.length > 0 && (
        <Section title="It sends to">
          <ul className="flex flex-col gap-1 text-sm">
            {manifest.hosts.map((h) => (
              <li key={h.host}>
                {h.host} <span className="text-muted-foreground">· {h.purpose}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <fieldset
        id={`${id}-projects`}
        className="flex flex-col gap-1"
        aria-describedby={projectsProblem ? `${id}-projects-error` : undefined}
      >
        <legend className="mb-1 text-xs font-medium text-muted-foreground">
          In these projects
        </legend>
        {projects.map((p) => (
          <Check
            key={p.id}
            id={`${id}-project-${p.id}`}
            label={p.name}
            checked={chosen.includes(p.id)}
            onChange={(on) => setChosen((c) => toggle(c, p.id, on))}
          />
        ))}
        {projectsProblem && (
          <p id={`${id}-projects-error`} className="text-sm text-destructive">
            {projectsProblem}
          </p>
        )}
      </fieldset>
      {unshown && <ErrorMessage error={unshown} />}
      <div className="flex gap-2">
        <CommandButton
          type="submit"
          touch
          write={install}
          showError={false}
          aria-describedby={offline}
        >
          Install
        </CommandButton>
        <Button variant="ghost" touch onClick={onBack}>
          Back
        </Button>
      </div>
    </form>
  );
}

/**
 * Why an operation is one an administrator ticks by name (tier 2b), as the registry says, or
 * undefined for one that is not.
 */
const sensitiveOf = (operation: string): readonly SensitiveReason[] | undefined =>
  (operations as Record<string, { sensitive?: readonly SensitiveReason[] }>)[operation]?.sensitive;

/** The tick that grants a sensitive operation: its title, then which risk applies (SA-11). */
const allowLabel = (operation: string) =>
  `Allow ${operationTitle(operation)}. ${sensitiveText(sensitiveOf(operation) ?? [])}`;

/** What a Scope names: an operation by its plain title, its name muted after it, or a group. */
function ScopeName({ operation, group }: { operation: string | null; group: string | null }) {
  return operation ? (
    <span className="text-xs text-muted-foreground">
      {operationTitle(operation)} <code>{operation}</code>
    </span>
  ) : (
    <span className="text-xs text-muted-foreground">Every operation of the {group} group</span>
  );
}

const UNINSTALL = "app-uninstall";
const APP_HEADING = "app-heading";

/**
 * One installed App (ADR 0014): what it may do, each Scope with its purpose, where it sends, the
 * projects it sees, a version waiting for approval with Approve, and Uninstall, which says first
 * what it stops.
 */
export function AppPage({ installationId }: { installationId: string }) {
  const app = useSuspenseQuery({
    ...installationList,
    select: (page) => page.items.find((a) => a.id === installationId),
  }).data;
  return app ? (
    <AppSettings app={app} />
  ) : (
    <SettingsLayout section="Apps">
      <NotHere title="This app is not installed" level={2} />
    </SettingsLayout>
  );
}

function AppSettings({ app }: { app: Installation }) {
  const offline = useOfflineReason();
  const projects = useSuspenseQuery(projectList).data.items;
  const nameOf = useActorNames();
  const [uninstalling, setUninstalling] = useState(false);
  const approve = useWrite("update-installation", { invalidates });
  const live = app.status === "active";
  const [ticked, setTicked] = useState<string[]>([]);
  const granted = app.scopes.flatMap((s) =>
    s.sensitive && s.granted && s.operation ? [s.operation] : [],
  );
  const facts: Fact[] = [
    ["Channel", app.channel],
    ["Client id", <code key="id">{app.client_id}</code>],
    ["Version", String(app.version)],
    ["API version", app.api_version],
    [
      "Installed",
      `${formatDate(app.installed_at)} by ${nameOf(app.installed_by_actor_id) ?? "Unknown"}`,
    ],
    ["Last used", app.last_used_at ? formatDateTime(app.last_used_at) : "Not used yet"],
    ...(app.uninstalled_at ? ([["Uninstalled", formatDate(app.uninstalled_at)]] as Fact[]) : []),
  ];
  return (
    <SettingsLayout section="Apps" page={app.name}>
      <div className="flex flex-wrap items-center gap-2">
        <PageHeading id={APP_HEADING}>{app.name}</PageHeading>
        {live && (
          // Asked first, in a dialog over the page (review S8).
          <UninstallApp
            app={app}
            open={uninstalling}
            onOpenChange={setUninstalling}
            trigger={
              <Button id={UNINSTALL} variant="ghost" size="sm" touch>
                Uninstall
              </Button>
            }
          />
        )}
      </div>
      {(app.publisher || app.description) && (
        <p className="text-sm text-muted-foreground">
          {[app.publisher && `By ${app.publisher}.`, app.description].filter(Boolean).join(" ")}
        </p>
      )}
      <Facts facts={facts} />
      {live && <Credentials app={app} />}
      {app.pending && live && (
        <Section title={`Version ${app.pending.version} is waiting for approval`}>
          <p className="text-sm">It asks for more than it holds now:</p>
          <Scopes scopes={app.pending.added_scopes} />
          {app.pending.added_scopes
            .filter((s) => s.sensitive && s.operation)
            .map((s) => (
              <Check
                key={s.operation}
                id={`approve-tick-${s.operation}`}
                label={allowLabel(s.operation as string)}
                checked={ticked.includes(s.operation as string)}
                onChange={(on) =>
                  setTicked((t) =>
                    on ? [...t, s.operation as string] : t.filter((o) => o !== s.operation),
                  )
                }
              />
            ))}
          {app.pending.added_hosts.length > 0 && <Hosts hosts={app.pending.added_hosts} />}
          <div className="flex flex-col items-start gap-2">
            <CommandButton
              touch
              write={approve}
              showError={false}
              aria-describedby={offline}
              onClick={() =>
                approve.mutate({
                  installation_id: app.id,
                  approve_pending: true,
                  // The sensitive Scopes held now stay, with those ticked here.
                  sensitive: [...granted, ...ticked],
                })
              }
            >
              Approve version {app.pending.version}
            </CommandButton>
            {approve.error && <ErrorMessage error={approve.error} />}
          </div>
        </Section>
      )}
      <Section title="What it may do">
        <Scopes scopes={app.scopes} />
      </Section>
      {app.hosts.length > 0 && (
        <Section title="Where it sends">
          <Hosts hosts={app.hosts} />
        </Section>
      )}
      <Section title="Projects">
        <p className="text-sm">
          {app.project_ids
            .map((id) => projects.find((p) => p.id === id)?.name ?? "A project you do not see")
            .join(", ")}
        </p>
      </Section>
    </SettingsLayout>
  );
}

/** Each Scope's purpose, what it names, and whether a sensitive one was granted. */
function Scopes({ scopes }: { scopes: Installation["scopes"] }) {
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {scopes.map((s, i) => (
        <li
          // biome-ignore lint/suspicious/noArrayIndexKey: the app's scopes in its manifest's order, two of which may share a purpose
          key={i}
          className="flex flex-col gap-0.5"
        >
          <span className={s.granted ? undefined : "text-muted-foreground"}>{s.purpose}</span>
          <ScopeName operation={s.operation} group={s.group} />
          {s.sensitive && s.operation && (
            <span className="text-xs text-muted-foreground">
              {s.granted
                ? "Allowed by name."
                : `Not allowed. ${sensitiveText(sensitiveOf(s.operation) ?? [])}`}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function Hosts({ hosts }: { hosts: Installation["hosts"] }) {
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {hosts.map((h) => (
        <li key={h.host}>
          {h.host} <span className="text-muted-foreground">· {h.purpose}</span>
        </li>
      ))}
    </ul>
  );
}

const ROTATE_CLIENT = "app-rotate-client";

/**
 * Its secrets, rotated on request (static review B5), as GitHub Apps rotate theirs: a new client
 * secret ends the old one at once, so it asks first; a new signing secret signs beside the old one
 * for a day, so it needs no confirmation. Each new one shows once, in a dialog over the page.
 */
function Credentials({ app }: { app: Installation }) {
  const offline = useOfflineReason();
  const rotate = useWrite("update-installation", { invalidates });
  const [confirming, setConfirming] = useState(false);
  const [shown, setShown] = useState<[string, string][] | null>(null);
  const run = (input: { rotate_client_secret?: true; rotate_signing_secret?: true }) =>
    rotate.mutate(
      { installation_id: app.id, ...input },
      {
        onSuccess: (r) => {
          setConfirming(false);
          setShown(
            r.client_secret
              ? [["Client secret", r.client_secret]]
              : [["Signing secret", r.signing_secret ?? ""]],
          );
        },
      },
    );
  return (
    <Section title="Secrets">
      <div className="flex flex-wrap gap-2">
        <ConfirmDialog
          open={confirming}
          trigger={
            <Button id={ROTATE_CLIENT} variant="ghost" size="sm" touch>
              Rotate client secret
            </Button>
          }
          onOpen={() => setConfirming(true)}
          title={`Rotate ${app.name}'s client secret?`}
          text={`Issue a new client secret for ${app.name}. The old one stops at once.`}
          action="Rotate"
          pending={rotate.isPending}
          error={rotate.error}
          describedBy={offline}
          onConfirm={() => run({ rotate_client_secret: true })}
          onCancel={() => {
            rotate.reset();
            setConfirming(false);
          }}
        />
        <CommandButton
          variant="ghost"
          size="sm"
          touch
          write={{ isPending: rotate.isPending && !confirming }}
          aria-describedby={offline}
          onClick={() => run({ rotate_signing_secret: true })}
        >
          Rotate signing secret
        </CommandButton>
      </div>
      {!confirming && rotate.error && <ErrorMessage error={rotate.error} />}
      <SecretDialog values={shown} onDone={() => setShown(null)} />
    </Section>
  );
}
