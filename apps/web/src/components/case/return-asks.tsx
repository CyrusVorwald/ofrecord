import { ASK_TEXT_MAX } from "@ofrecord/schemas/limits";
import { Button } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { useId, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, Select, selectOptions, TextField } from "@/components/fields";
import { keyOf, type ReturnAsksState } from "@/lib/return-asks";

/**
 * What a Return asks the requester to fix, under its reason (docs/client-architecture.md, Checks
 * (A)): the server's line and each ask with Remove, read out as they change, with the problem the
 * decision's `error` finds at it, then Add ask from the candidates not yet asked, each by its
 * sentence, and an ask in the reviewer's own words. A failure to suggest shows here; the asks
 * already shown stay.
 */
export function ReturnAsks({ asks, error }: { asks: ReturnAsksState; error: unknown }) {
  const id = useId();
  const [picked, setPicked] = useState("");
  const [words, setWords] = useState("");
  // The candidate the select shows: the one picked, while it is still to add, else the first.
  const choice = asks.addable.find((c) => keyOf(c) === picked) ?? asks.addable[0];
  if (!asks.live) return null;
  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-3 text-sm">
      <h3 id={`${id}-heading`} className="flex items-center gap-2 font-medium">
        Asks
        {asks.pending && <Spinner aria-hidden className="size-3.5 text-muted-foreground" />}
      </h3>
      <div aria-live="polite" className="flex flex-col gap-3 empty:hidden">
        {asks.line && <p className="text-pretty text-muted-foreground">{asks.line}</p>}
        {asks.chosen.length > 0 && (
          <ul className="flex flex-col divide-y">
            {asks.chosen.map((a, i) => (
              <li key={a.key} className="flex items-center justify-between gap-3 py-1.5">
                <span className="flex flex-col text-pretty">
                  {a.text}
                  <span className="text-destructive empty:hidden">
                    {["about", "check_run_id", "origin", "text"]
                      .map((field) => problemAt(error, `asks.${i}.${field}`))
                      .find(Boolean)}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  touch
                  aria-label={`Remove: ${a.text}`}
                  onClick={() => asks.remove(a.key)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {asks.error !== null && <ErrorMessage error={asks.error} />}
      {choice && (
        <div className="flex items-end gap-2">
          <Select
            id={`${id}-add`}
            label="Ask for"
            className="min-w-0 flex-1"
            value={keyOf(choice)}
            onChange={setPicked}
          >
            {selectOptions(asks.addable.map((c) => [keyOf(c), c.text]))}
          </Select>
          <Button
            variant="outline"
            touch
            onClick={() => {
              asks.add(keyOf(choice));
              setPicked("");
            }}
          >
            Add ask
          </Button>
        </div>
      )}
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!words.trim()) return;
          asks.addOwn(words);
          setWords("");
        }}
      >
        <TextField
          id={`${id}-own`}
          label="In your own words"
          problem={undefined}
          value={words}
          maxLength={ASK_TEXT_MAX}
          onChange={(event) => setWords(event.target.value)}
        />
        <Button type="submit" variant="outline" touch disabled={!words.trim()}>
          Add your own ask
        </Button>
      </form>
    </section>
  );
}
