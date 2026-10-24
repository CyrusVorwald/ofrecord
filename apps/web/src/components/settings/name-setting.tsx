import { useEffect, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { TextField, useProblems } from "@/components/fields";

/** The write a name sends: what the field needs of `useWrite`'s or `useUndoableWrite`'s answer. */
interface NameWrite {
  error: Error | null;
  isPending: boolean;
  reset: () => void;
}

/**
 * A name that is a setting, an organization's or a project's, as Linear's workspace name is: an
 * input always shown, at its own size, with no Rename to press and no Save row (Layers, not
 * reveals). Enter or leaving the field sends what was typed when it changed; Escape puts the name
 * back, but for a rename already out, which it never pretends to take back ("Saving…" says so);
 * what is typed while one is out is kept. The server alone checks it, its problem at the field; the write's toast says it was
 * renamed, with Undo. A reader who may not rename it reads the name alone.
 */
export function NameSetting({
  id,
  name,
  label = "Name",
  field = "name",
  what,
  manages,
  write,
  send,
}: {
  id: string;
  name: string;
  label?: string;
  /** The input's field the server names a problem at: `name`, or a person's `display_name`. */
  field?: string;
  /** What the field is for, its description: "The organization's name". */
  what: string;
  manages: boolean;
  write: NameWrite;
  /** Sends the typed name. */
  send: (name: string) => void;
}) {
  const [typed, setTyped] = useState(name);
  // The name the field last took from the server, and the name in flight: an arriving name
  // replaces the field only when the field still holds one of them, so text typed since is kept.
  const base = useRef(name);
  const sent = useRef<string | null>(null);
  const { problems, unshown } = useProblems(write.error, [[field, id]]);
  // A rename from elsewhere, an Undo, or the sent name landing shows here, unless the reader has
  // typed something else since.
  useEffect(() => {
    if (base.current === name) return;
    setTyped((now) => (now === base.current || now === sent.current ? name : now));
    base.current = name;
  }, [name]);
  if (!manages)
    return (
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-sm text-muted-foreground">{name}</span>
      </div>
    );
  const commit = () => {
    if (typed === name || write.isPending) return;
    sent.current = typed;
    send(typed);
  };
  return (
    <div className="flex flex-col gap-1">
      <TextField
        id={id}
        label={label}
        value={typed}
        description={write.isPending ? "Saving…" : what}
        problem={problems[field]}
        aria-busy={write.isPending || undefined}
        onChange={(event) => {
          setTyped(event.target.value);
          if (write.error) write.reset();
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape" && (write.isPending || typed !== name)) {
            // Taken here, so a layer around the field stays open. While a rename is out, Escape
            // takes nothing back: the field says it is saving, and its Undo is in the toast.
            event.preventDefault();
            event.stopPropagation();
            if (write.isPending) return;
            setTyped(name);
            write.reset();
          }
        }}
      />
      {unshown && <ErrorMessage error={unshown} />}
    </div>
  );
}
