import {
  type ChannelKind,
  type ChannelMode,
  channelKinds,
  channelModes,
} from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { queryOptions, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Check, Select, selectOptions } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { apiFetch, type Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Rules = Output<"list-permission-rules">;
type Rule = Rules["rules"][number];

export const permissionRules = queryOptions({
  queryKey: keys.lists("permission-rules"),
  queryFn: ({ signal }) => apiFetch("list-permission-rules", {}, { signal }),
});

/** Each channel and mode as the page names them. */
const channelWords: Record<ChannelKind, string> = {
  assistant: "The assistant",
  mcp: "MCP clients",
  api: "REST OAuth clients",
  app: "Apps",
};
const modeWords: Record<ChannelMode, string> = {
  read_only: "Read only",
  draft_all: "Draft every write",
  default: "Act on safe writes, draft the rest",
};
const effectWords = { act: "Acts", draft: "Drafts", deny: "Refuses" } as const;

/**
 * Permissions (ADR 0013, section 9): what the assistant and outside clients may do by themselves.
 * For each channel, the modes the organization offers, which projects and people choose from, the
 * loosest offered applying where no one chose; the rules in force, at every layer, each with
 * Remove; and a check of what one operation would get, by the same code that decides a real call.
 * No layer here lets a client decide a review or an approval.
 */
export function PermissionsPage() {
  const rules = useSuspenseQuery(permissionRules).data;
  return (
    <SettingsLayout section="Permissions">
      <Section title="Modes">
        <div className="flex flex-col gap-4">
          {channelKinds.map((kind) => (
            <ModeChoice key={kind} kind={kind} rules={rules} />
          ))}
        </div>
      </Section>
      <Section title="Rules">
        {rules.rules.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No rules. The tiers decide: safe internal writes act, the rest wait as drafts.
          </p>
        ) : (
          <ListGroup name="Rules" layout="plain">
            {rules.rules.map((rule) => (
              <RuleRow key={rule.rule_id} rule={rule} />
            ))}
          </ListGroup>
        )}
      </Section>
      <Explain />
    </SettingsLayout>
  );
}

/** One channel's offered modes, ticked; saving the set is one write. */
function ModeChoice({ kind, rules }: { kind: ChannelKind; rules: Rules }) {
  const id = useId();
  const offline = useOfflineReason();
  const stored = rules.modes.find((m) => m.layer === "organization" && m.channel_kind === kind);
  const [offered, setOffered] = useState<ChannelMode[]>(stored?.modes ?? [...channelModes]);
  const write = useWrite("set-permission-mode", { invalidates: [keys.lists("permission-rules")] });
  const changed = [...offered].sort().join() !== [...(stored?.modes ?? channelModes)].sort().join();
  return (
    <fieldset className="flex flex-col gap-1 text-sm" aria-describedby={offline}>
      <legend className="font-medium">{channelWords[kind]}</legend>
      <div className="flex flex-wrap gap-x-4">
        {channelModes.map((mode) => (
          <Check
            key={mode}
            id={`${id}-${mode}`}
            label={modeWords[mode]}
            checked={offered.includes(mode)}
            onChange={(on) =>
              setOffered((all) => (on ? [...all, mode] : all.filter((m) => m !== mode)))
            }
          />
        ))}
      </div>
      {changed && (
        <div>
          <CommandButton
            size="sm"
            touch
            pending={write.isPending}
            disabled={offered.length === 0}
            onClick={() =>
              write.mutate({ layer: "organization", channel_kind: kind, modes: offered })
            }
          >
            Save
          </CommandButton>
        </div>
      )}
      {write.error && <ErrorMessage error={write.error} />}
    </fieldset>
  );
}

/** One rule: its name, what it does to which operations, its layer and version, and Remove. */
function RuleRow({ rule }: { rule: Rule }) {
  const [confirming, setConfirming] = useState(false);
  const remove = useWrite("remove-permission-rule", {
    invalidates: [keys.lists("permission-rules")],
  });
  const layer =
    rule.layer === "organization"
      ? "Organization"
      : rule.layer === "project"
        ? "Project"
        : "Your own";
  return (
    <ListRow layout="plain" render={<li />} className="flex-col items-start gap-2">
      <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1">
          <span className="font-medium">{rule.name}</span>
          <span className="block text-sm text-muted-foreground">
            {effectWords[rule.effect]} {rule.operations.join(", ")}
            {rule.channels.length > 0 && ` through ${rule.channels.join(", ")}`} · {layer} · Version{" "}
            {rule.version}
          </span>
        </span>
        {!confirming && (
          <Button
            variant="ghost"
            size="xs"
            touch
            className="text-muted-foreground"
            aria-label={`Remove ${rule.name}`}
            onClick={() => setConfirming(true)}
          >
            Remove
          </Button>
        )}
      </div>
      {confirming && (
        <InlineConfirm
          text={`Remove ${rule.name}. Acts it decided keep naming this version.`}
          action="Remove"
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate({ rule_id: rule.rule_id })}
          onCancel={() => setConfirming(false)}
        />
      )}
    </ListRow>
  );
}

/** What one operation through one channel would get, with the rule that decides it. */
function Explain() {
  const id = useId();
  const [operation, setOperation] = useState("create-comment");
  const [channel, setChannel] = useState<ChannelKind>("mcp");
  const answer = useQuery({
    queryKey: keys.explain(operation, channel),
    queryFn: ({ signal }) => apiFetch("explain-permission", { operation, channel }, { signal }),
  });
  return (
    <Section title="Check an operation">
      <div className="flex flex-col gap-3 md:flex-row">
        <Select
          id={`${id}-channel`}
          label="Through"
          value={channel}
          onChange={(v) => setChannel(v as ChannelKind)}
        >
          {selectOptions(channelKinds.map((k) => [k, channelWords[k]] as const))}
        </Select>
        <Select id={`${id}-operation`} label="Operation" value={operation} onChange={setOperation}>
          {selectOptions(OPERATIONS.map((o) => [o, o.replaceAll("-", " ")] as const))}
        </Select>
      </div>
      <p role="status" className="text-sm">
        {answer.data?.sentence ?? ""}
      </p>
    </Section>
  );
}

/** The writes a check is offered for, the commonest an outside client makes. */
const OPERATIONS = [
  "create-comment",
  "update-record",
  "create-record",
  "claim-assignment",
  "add-evidence",
  "decide",
  "close-case",
  "delete-view",
  "invite-member",
] as const;
