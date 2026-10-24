import { Button } from "@ofrecord/ui/components/button";
import { type FormEvent, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { TextField, useProblems } from "@/components/fields";
import { SettingRow } from "./setting-row";
import { useOfflineReason } from "./settings-layout";

/** The write a rename sends: what the row needs of `useUndoableWrite`'s answer. */
interface RenameWrite {
  error: Error | null;
  isPending: boolean;
  reset: () => void;
}

/**
 * A name as a setting (wave 7, SA-8 and SA-13), the organization's or the reader's own: the name on
 * its row, and Rename for whoever may, which opens the field in place with Save, and Cancel or
 * Escape; the server alone checks what was typed, its problem shown at the field. `send` sends the
 * typed name and calls `done` once it is saved; the write's toast says so, with Undo.
 */
export function RenameRow({
  id,
  name,
  what,
  manages,
  write,
  field,
  send,
}: {
  id: string;
  name: string;
  /** What the button and form are named: "Rename the organization", "Change your name". */
  what: string;
  manages: boolean;
  write: RenameWrite;
  /** The input field the server's problem names. */
  field: string;
  send: (name: string, done: () => void) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const offline = useOfflineReason();
  const { problems, unshown } = useProblems(write.error, [[field, id]]);
  const close = () => {
    setRenaming(false);
    write.reset();
    requestAnimationFrame(() => renameButton.current?.focus());
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    send(String(new FormData(event.currentTarget).get("name") ?? ""), close);
  };
  return (
    <SettingRow
      id={`${id}-row`}
      label="Name"
      line={name}
      control={
        manages &&
        !renaming && (
          <Button
            ref={renameButton}
            variant="outline"
            touch
            aria-label={what}
            onClick={() => setRenaming(true)}
          >
            Rename
          </Button>
        )
      }
    >
      {renaming && (
        <form
          noValidate
          aria-label={what}
          className="flex flex-col gap-2 md:flex-row md:items-end"
          onSubmit={submit}
          onKeyDown={(event) => event.key === "Escape" && close()}
        >
          <TextField
            id={id}
            name="name"
            label="Name"
            defaultValue={name}
            problem={problems[field]}
            autoFocus
          />
          <div className="flex gap-2">
            <CommandButton type="submit" touch pending={write.isPending} aria-describedby={offline}>
              Save
            </CommandButton>
            <Button variant="ghost" touch onClick={close}>
              Cancel
            </Button>
          </div>
          {unshown && <ErrorMessage error={unshown} />}
        </form>
      )}
    </SettingRow>
  );
}
