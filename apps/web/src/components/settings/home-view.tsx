import type { HomeView, ViewRow } from "@ofrecord/schemas";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Check, Select } from "@/components/fields";
import { Section } from "@/components/section";
import { setSingleKeys } from "@/lib/actions";
import { keys } from "@/lib/keys";
import { apple } from "@/lib/send-keys";
import { useSession } from "@/lib/session";
import { projectList } from "@/lib/tables";
import { viewList } from "@/lib/views";
import { useWrite } from "@/lib/writes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

/** A home view as the select holds it: `inbox`, `work`, `project:<id>`, `view:<id>`, or "" for none. */
const choiceValue = (v: HomeView | null): string =>
  v === null ? "" : v.id ? `${v.kind}:${v.id}` : v.kind;
const viewOf = (value: string): HomeView | null => {
  if (value === "") return null;
  const [kind, id] = value.split(":") as [HomeView["kind"], string | undefined];
  return { kind, id: id ?? null };
};

/**
 * What a home view may be (wave 7, OWN-1), as Linear's Default home view offers Inbox, My issues,
 * and a view: the Inbox, My work, each open Project's cases, and each saved case View the reader
 * may open, under its Project.
 */
function useChoices(): { value: string; label: string; group?: string }[] {
  const projects = (useQuery(projectList).data?.items ?? []).filter((p) => !p.archived_at);
  const saved = useQueries({ queries: projects.map((p) => viewList(p.id)) });
  return [
    { value: "inbox", label: "Inbox" },
    { value: "work", label: "My work" },
    ...projects.flatMap((p, i) => [
      { value: `project:${p.id}`, label: `${p.name} cases`, group: p.name },
      ...((saved[i]?.data?.items ?? []) as ViewRow[])
        .filter((v) => v.target === "cases")
        .map((v) => ({ value: `view:${v.id}`, label: v.name, group: p.name })),
    ]),
  ];
}

/**
 * One select of a home view and Save, the server's refusal under it: "" is `unset`, what the
 * reader gets when they choose none. Save is disabled while the select holds what is stored.
 */
function HomeViewForm({
  id,
  label,
  stored,
  unset,
  pending,
  error,
  onSave,
}: {
  id: string;
  label: string;
  stored: HomeView | null;
  unset: string;
  pending: boolean;
  error: unknown;
  onSave: (view: HomeView | null, saved: () => void) => void;
}) {
  const [chosen, setChosen] = useState<string>();
  const value = chosen ?? choiceValue(stored);
  const choices = useChoices();
  const offline = useOfflineReason();
  const groups = [...new Set(choices.flatMap((c) => (c.group ? [c.group] : [])))];
  return (
    <form
      noValidate
      aria-label={label}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(viewOf(value), () => setChosen(undefined));
      }}
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <Select id={id} label={label} value={value} onChange={setChosen}>
          <NativeSelectOption value="">{unset}</NativeSelectOption>
          {choices
            .filter((c) => !c.group)
            .map((c) => (
              <NativeSelectOption key={c.value} value={c.value}>
                {c.label}
              </NativeSelectOption>
            ))}
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {choices
                .filter((c) => c.group === g)
                .map((c) => (
                  <NativeSelectOption key={c.value} value={c.value}>
                    {c.label}
                  </NativeSelectOption>
                ))}
            </optgroup>
          ))}
        </Select>
        <CommandButton
          type="submit"
          touch
          pending={pending}
          disabled={value === choiceValue(stored)}
          aria-describedby={offline || undefined}
          aria-label={`Save ${label.toLowerCase()}`}
        >
          Save
        </CommandButton>
      </div>
      {error ? <ErrorMessage error={error} /> : null}
    </form>
  );
}

/**
 * The reader's own preferences (wave 7, OWN-1; Linear's Settings, Preferences): the home view they
 * land on when they open OfRecord. None chosen, the organization's default applies, else the
 * Inbox.
 */
export function PreferencesPage() {
  const session = useSession();
  const save = useWrite("update-my-preferences", { invalidates: [keys.session()] });
  return (
    <SettingsLayout section="Preferences">
      <Section title="Home view">
        <p className="text-sm text-muted-foreground">
          Where you land when you open OfRecord, and where G then H goes.
        </p>
        <HomeViewForm
          id="home-view"
          label="Home view"
          stored={session.member?.home_view ?? null}
          unset="The organization's default"
          pending={save.isPending}
          error={save.error}
          onSave={(home_view, saved) => save.mutate({ home_view }, { onSuccess: saved })}
        />
      </Section>
      <SingleKeysSection on={session.member?.single_key_shortcuts ?? true} />
    </SettingsLayout>
  );
}

/**
 * Single-key shortcuts (interaction standard KB-7, WCAG 2.1.4), as GitHub's "Character keys": on
 * by default; off, J, C, G then I and every other key typed alone do nothing, and keys held with
 * Ctrl or Cmd still act, so nothing is out of reach. A person's own soft write: it applies at once
 * and goes back if the server refuses it.
 */
function SingleKeysSection({ on }: { on: boolean }) {
  const save = useWrite("update-my-preferences", { invalidates: [keys.session()] });
  const [shown, setShown] = useState<boolean>();
  const checked = shown ?? on;
  const offline = useOfflineReason();
  return (
    <Section title="Keyboard">
      <Check
        id="single-key-shortcuts"
        label="Single-key shortcuts"
        description={`Keys typed alone, such as J, C, and G then I. Off, only keys held with ${apple ? "⌘" : "Ctrl"} act.`}
        checked={checked}
        disabled={!!offline}
        onChange={(next) => {
          setShown(next);
          setSingleKeys(next);
          save.mutate(
            { single_key_shortcuts: next },
            {
              onError: () => {
                setShown(undefined);
                setSingleKeys(on);
              },
            },
          );
        }}
      />
      {save.error ? <ErrorMessage error={save.error} /> : null}
    </Section>
  );
}

/**
 * The organization's default home view (wave 7, OWN-1; Linear's workspace default home view): where
 * a member who chose none lands. Not set, the Inbox. Read as text by a reader who may not change it.
 */
export function DefaultHomeViewSection({
  stored,
  manages,
}: {
  stored: HomeView | null;
  manages: boolean;
}) {
  const save = useWrite("update-organization-settings", {
    invalidates: [keys.organizationSettings(), keys.session()],
  });
  const choices = useChoices();
  return (
    <Section title="Default home view">
      <p className="text-sm text-muted-foreground">
        Where members land when they open OfRecord, unless they choose their own.
        {manages
          ? ""
          : ` It is ${choices.find((c) => c.value === choiceValue(stored))?.label ?? "the Inbox"}.`}
      </p>
      {manages && (
        <HomeViewForm
          id="default-home-view"
          label="Default home view"
          stored={stored}
          unset="Inbox"
          pending={save.isPending}
          error={save.error}
          onSave={(default_home_view, saved) =>
            save.mutate({ default_home_view }, { onSuccess: saved })
          }
        />
      )}
    </Section>
  );
}
