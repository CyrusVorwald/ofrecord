import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { InlineConfirm } from "@/components/inline-confirm";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { assistantLine, assistantWith } from "@/lib/organization-settings";
import { useUndoableWrite } from "@/lib/writes";
import { SettingRow } from "./setting-row";
import { useOfflineReason } from "./settings-layout";

type Settings = Output<"get-organization-settings">;
const choices = { "": "Not set", on: "On", off: "Off" } as const;
type Choice = keyof typeof choices;
const choiceOf = (setting: boolean | null): Choice =>
  setting === null ? "" : setting ? "on" : "off";
const settingOf = (choice: Choice): boolean | null => (choice === "" ? null : choice === "on");

/**
 * Whether the assistant serves the Organization (wave 6; DECISIONS.md, `assistant_enabled`; wave 7,
 * SA-8): one row, what is in force in a line and the select at its end for a reader who manages
 * the Organization. Turning it off is saved as chosen, said in a toast with Undo; turning it on
 * asks once first, naming what it will start doing. Off, the panel and Draft my reason are not
 * offered, and the assistant's operations refuse.
 */
export function AssistantRow({ settings, manages }: { settings: Settings; manages: boolean }) {
  const stored = settings.assistant_enabled;
  const before = useRef(stored);
  const [asking, setAsking] = useState<Choice>();
  const offline = useOfflineReason();
  const save = useUndoableWrite("update-organization-settings", {
    // What the page offers follows the setting: the panel and Draft my reason read the meta.
    invalidates: [keys.organizationSettings(), keys.meta()],
    undo: (input) => {
      const was = before.current;
      return {
        title: `Assistant set to ${choices[choiceOf(input.assistant_enabled ?? null)].toLowerCase()}`,
        revert: (send) => send("update-organization-settings", { assistant_enabled: was }),
      };
    },
  });
  const send = (choice: Choice) => {
    before.current = stored;
    setAsking(undefined);
    save.mutate({ assistant_enabled: settingOf(choice) });
  };
  const choose = (choice: Choice) => {
    if (choice === choiceOf(stored)) return;
    const turnsOn = !settings.assistant_in_force && assistantWith(settings, settingOf(choice));
    if (turnsOn) setAsking(choice);
    else send(choice);
  };
  return (
    <SettingRow
      id="assistant-row"
      label="Assistant"
      line={assistantLine(settings)}
      control={
        manages &&
        settings.assistant_available && (
          <NativeSelect
            id="assistant-enabled"
            aria-labelledby="assistant-row-label"
            aria-describedby={offline ? `assistant-row-line ${offline}` : "assistant-row-line"}
            value={asking ?? choiceOf(stored)}
            disabled={save.isPending}
            onChange={(event) => choose(event.target.value as Choice)}
            data-touch
            className="w-full"
          >
            {(Object.keys(choices) as Choice[]).map((c) => (
              <NativeSelectOption key={c} value={c}>
                {choices[c]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )
      }
    >
      {asking !== undefined && (
        <InlineConfirm
          text="From now on: the assistant answers members and drafts reasons when asked."
          action="Turn on"
          destructive={false}
          pending={save.isPending}
          describedBy={offline}
          onConfirm={() => send(asking)}
          onCancel={() => setAsking(undefined)}
        />
      )}
      {save.error && <ErrorMessage error={save.error} />}
    </SettingRow>
  );
}
