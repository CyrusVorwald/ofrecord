import type { HomeView, ViewRow } from "@ofrecord/schemas";
import type { Theme, TimeFormat } from "@ofrecord/schemas/lists";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { Check, Select } from "@/components/fields";
import { RadioChoice } from "@/components/radio-choice";
import { Section } from "@/components/section";
import { textLink } from "@/components/tab-link";
import { setSingleKeys } from "@/lib/actions";
import type { Input } from "@/lib/api";
import { heldZone, holdReaderTime } from "@/lib/format";
import { keys } from "@/lib/keys";
import { apple } from "@/lib/send-keys";
import { useSession } from "@/lib/session";
import { projectList } from "@/lib/tables";
import { applyTheme } from "@/lib/theme";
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
 * One select of a home view, saved as it is chosen, with no Save (Linear's and GitHub's
 * preferences; daily walkthrough D-14): what was chosen shows at once, goes back if the server
 * refuses it, and its refusal shows under it. "" is `unset`, what the reader gets when they
 * choose none.
 */
function HomeViewSelect({
  id,
  label,
  stored,
  unset,
  error,
  onChoose,
}: {
  id: string;
  label: string;
  stored: HomeView | null;
  unset: string;
  error: unknown;
  onChoose: (view: HomeView | null, refused: () => void) => void;
}) {
  const [chosen, setChosen] = useState<string>();
  const value = chosen ?? choiceValue(stored);
  const choices = useChoices();
  const offline = useOfflineReason();
  const groups = [...new Set(choices.flatMap((c) => (c.group ? [c.group] : [])))];
  return (
    <div className="flex flex-col gap-2">
      <Select
        id={id}
        label={label}
        hideLabel
        value={value}
        disabled={!!offline}
        description={offline ?? "Saved as you choose."}
        className="md:max-w-sm"
        onChange={(next) => {
          setChosen(next);
          onChoose(viewOf(next), () => setChosen(undefined));
        }}
      >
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
      {error ? <ErrorMessage error={error} /> : null}
    </div>
  );
}

/** What the organization's default home view is called, where the session says it: "Inbox". */
const homeNames: Record<HomeView["kind"], string> = {
  inbox: "Inbox",
  work: "My work",
  project: "a project's cases",
  view: "a saved view",
};

/**
 * The reader's own preferences (wave 7, OWN-1 and daily walkthrough D-14; Linear's Settings,
 * Preferences): the home view they land on, their theme, how they read times, and single-key
 * shortcuts, each saved as it is chosen. None chosen, the organization's default home view
 * applies, else the Inbox.
 */
export function PreferencesPage() {
  const session = useSession();
  const save = useWrite("update-my-preferences", { invalidates: [keys.session()] });
  const own = session.member?.home_view ?? null;
  // With no choice of their own, where they land is the organization's default, named.
  const fallback = own === null ? ` (${homeNames[session.home.kind]})` : "";
  return (
    <SettingsLayout section="Preferences">
      <Section title="Home view">
        <p className="text-sm text-muted-foreground">
          Where you land when you open OfRecord, and where G then H goes.
        </p>
        <HomeViewSelect
          id="home-view"
          label="Home view"
          stored={own}
          unset={`The organization's default${fallback}`}
          error={save.error}
          onChoose={(home_view, refused) => save.mutate({ home_view }, { onError: refused })}
        />
      </Section>
      <ThemeSection theme={session.member?.theme ?? "system"} />
      <TimeSection format={session.member?.time_format ?? "24h"} />
      <SingleKeysSection on={session.member?.single_key_shortcuts ?? true} />
    </SettingsLayout>
  );
}

const themeChoices: [Theme, string][] = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/**
 * One of the reader's own preferences, saved as it is chosen (review N4): shown and `apply`d at
 * once, sent, and put back to what the server holds if the server refuses it. Only the latest
 * choice decides: a refusal of an earlier one, overtaken by another still on its way, changes
 * nothing, so it never goes back to a stale value.
 */
function usePreference<T>(
  stored: T,
  input: (value: T) => Input<"update-my-preferences">,
  apply: (value: T) => void = () => {},
) {
  const save = useWrite("update-my-preferences", { invalidates: [keys.session()] });
  const [shown, setShown] = useState<{ value: T }>();
  const latest = useRef(0);
  const held = useRef(stored);
  useEffect(() => {
    held.current = stored;
  }, [stored]);
  const choose = (value: T) => {
    const mine = ++latest.current;
    setShown({ value });
    apply(value);
    save.mutate(input(value), {
      onError: () => {
        if (mine !== latest.current) return;
        setShown(undefined);
        apply(held.current);
      },
    });
  };
  return { current: shown ? shown.value : stored, choose, error: save.error };
}

/**
 * A choice of one among a few, as a radio group under a short legend, which names the group, with
 * its longer words as the group's description (review N4).
 */
function PreferenceChoices<T extends string>({
  name,
  legend,
  description,
  choices,
  pref,
}: {
  name: string;
  legend: string;
  description: ReactNode;
  choices: [T, string][];
  pref: { current: T; choose: (value: T) => void; error: unknown };
}) {
  const offline = useOfflineReason();
  return (
    <>
      <fieldset
        className="flex flex-col gap-1"
        disabled={!!offline}
        aria-describedby={`${name}-description`}
      >
        <legend className="sr-only">{legend}</legend>
        <p id={`${name}-description`} className="mb-1 text-sm text-pretty text-muted-foreground">
          {description}
        </p>
        {choices.map(([value, label]) => (
          <RadioChoice
            key={value}
            id={`${name}-${value}`}
            name={name}
            label={label}
            checked={pref.current === value}
            onChange={() => pref.choose(value)}
          />
        ))}
      </fieldset>
      {pref.error ? <ErrorMessage error={pref.error} /> : null}
    </>
  );
}

/**
 * The reader's theme (owner, 24 October), as GitHub's Theme mode: their system's light or dark,
 * or always one; drawn at once and saved as it is chosen, kept in this browser so the next page
 * opens in it with no flash. More contrast follows the system's setting with any choice.
 */
function ThemeSection({ theme }: { theme: Theme }) {
  const pref = usePreference(theme, (value) => ({ theme: value }), applyTheme);
  return (
    <Section title="Theme">
      <PreferenceChoices
        name="theme"
        legend="Theme"
        description="System follows your device's light or dark setting. Your device's more-contrast setting applies to each."
        choices={themeChoices}
        pref={pref}
      />
    </Section>
  );
}

/** "14:05" and "2:05 pm", each as the reader would read it. */
const formatChoices: [TimeFormat, string][] = [
  ["24h", "24-hour, 14:05"],
  ["12h", "12-hour, 2:05 pm"],
];

/**
 * How the reader reads times (daily walkthrough D-14), as Slack's Language and region: on a
 * 24-hour or a 12-hour clock, every time shown after following it at once (review N5); the zone
 * they are shown in is on Profile.
 */
function TimeSection({ format }: { format: TimeFormat }) {
  const pref = usePreference(
    format,
    (value) => ({ time_format: value }),
    (value) => holdReaderTime(heldZone(), value),
  );
  return (
    <Section title="Time">
      <PreferenceChoices
        name="time-format"
        legend="Time format"
        description={
          <>
            How times are written. They show in your own time zone, which you set on{" "}
            <Link to="/settings/profile" className={textLink}>
              Profile
            </Link>
            .
          </>
        }
        choices={formatChoices}
        pref={pref}
      />
    </Section>
  );
}

/**
 * Single-key shortcuts (interaction standard KB-7, WCAG 2.1.4), as GitHub's "Character keys": on
 * by default; off, J, C, G then I and every other key typed alone do nothing, and keys held with
 * Ctrl or Cmd still act, so nothing is out of reach. A person's own soft write: it applies at once
 * and goes back if the server refuses it.
 */
function SingleKeysSection({ on }: { on: boolean }) {
  const pref = usePreference(on, (value) => ({ single_key_shortcuts: value }), setSingleKeys);
  const offline = useOfflineReason();
  return (
    <Section title="Keyboard">
      <Check
        id="single-key-shortcuts"
        label="Single-key shortcuts"
        description={`Keys typed alone, such as J, C, and G then I. Off, only keys held with ${apple ? "⌘" : "Ctrl"} act.`}
        checked={pref.current}
        disabled={!!offline}
        onChange={pref.choose}
      />
      {pref.error ? <ErrorMessage error={pref.error} /> : null}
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
        <HomeViewSelect
          id="default-home-view"
          label="Default home view"
          stored={stored}
          unset="Inbox"
          error={save.error}
          onChoose={(default_home_view, refused) =>
            save.mutate({ default_home_view }, { onError: refused })
          }
        />
      )}
    </Section>
  );
}
