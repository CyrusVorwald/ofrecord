import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Facts } from "@/components/facts";
import { Select } from "@/components/fields";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

type Settings = Output<"get-organization-settings">;
const onOff = (on: boolean) => (on ? "On" : "Off");
const choices = { "": "Not set", on: "On", off: "Off" } as const;
type Choice = keyof typeof choices;
const choiceOf = (setting: boolean | null): Choice =>
  setting === null ? "" : setting ? "on" : "off";

/**
 * Whether the assistant serves the Organization (wave 6; DECISIONS.md, `assistant_enabled`), under
 * the deployment's: what not set means, whether this deployment serves it, and what is in force;
 * the choice made by a reader who manages the Organization, read as text by anyone else. Off, the
 * panel and Draft my reason are not offered, and the assistant's operations refuse.
 */
export function AssistantSection({ settings, manages }: { settings: Settings; manages: boolean }) {
  return (
    <Section title="Assistant">
      <Facts
        facts={[
          ["When not set", onOff(settings.assistant_enabled_default)],
          [
            "This deployment",
            settings.assistant_available ? "Serves the assistant" : "Has no assistant",
          ],
          ["In force", onOff(settings.assistant_in_force)],
          ...(manages
            ? []
            : [["Assistant", choices[choiceOf(settings.assistant_enabled)]] as [string, string]]),
        ]}
      />
      {manages && settings.assistant_available && (
        <AssistantForm stored={settings.assistant_enabled} />
      )}
    </Section>
  );
}

function AssistantForm({ stored }: { stored: boolean | null }) {
  const [chosen, setChosen] = useState<Choice>();
  const value = chosen ?? choiceOf(stored);
  const offline = useOfflineReason();
  const save = useWrite("update-organization-settings", {
    // What the page offers follows the setting: the panel and Draft my reason read the meta.
    invalidates: [keys.organizationSettings(), keys.meta()],
  });
  const send = () =>
    save.mutate(
      { assistant_enabled: value === "" ? null : value === "on" },
      { onSuccess: () => setChosen(undefined) },
    );
  return (
    <form
      noValidate
      aria-label="Assistant"
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <Select
          id="assistant-enabled"
          label="Assistant"
          value={value}
          onChange={(v) => setChosen(v as Choice)}
        >
          {(Object.keys(choices) as Choice[]).map((c) => (
            <NativeSelectOption key={c} value={c}>
              {choices[c]}
            </NativeSelectOption>
          ))}
        </Select>
        <CommandButton
          type="submit"
          touch
          pending={save.isPending}
          disabled={value === choiceOf(stored)}
          aria-describedby={offline || undefined}
          aria-label="Save assistant setting"
        >
          Save
        </CommandButton>
      </div>
      {save.error && <ErrorMessage error={save.error} />}
    </form>
  );
}
