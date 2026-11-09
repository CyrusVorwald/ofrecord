import { useQuery, useQueryClient } from "@tanstack/react-query";
import Bold from "@tiptap/extension-bold";
import Document from "@tiptap/extension-document";
import HardBreak from "@tiptap/extension-hard-break";
import Heading from "@tiptap/extension-heading";
import Italic from "@tiptap/extension-italic";
import { BulletList, ListItem, ListKeymap, OrderedList } from "@tiptap/extension-list";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { keys } from "@/lib/keys";
import { notesOptions } from "@/lib/meetings";

import "../pages/page-editor.css";

interface OnMeeting {
  project_id: string;
  meeting_id: string;
}

/** A save waits this long after typing stops, as the page editor's does. */
const SETTLE_MS = 800;

/**
 * Your notes (ADR 0018, section 4): one person's notepad for the meeting, typed as rough notes,
 * "# " making a heading as Granola's does; saved a moment after typing stops and when focus leaves,
 * each save stamped with the device's instant so a late older one is ignored; private to the
 * writer, which the field says. Only an attendee has them (the meeting page mounts them for one).
 */
export function NotesEditor({ at }: { at: OnMeeting }) {
  const notes = useQuery(notesOptions(at));
  return notes.isSuccess ? (
    <Loaded at={at} initial={notes.data.content} />
  ) : (
    <div className="min-h-48" />
  );
}

type Saving = "saved" | "waiting" | "saving" | "failed";

function Loaded({ at, initial }: { at: OnMeeting; initial: Record<string, unknown> | null }) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState<Saving>("saved");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const save = async (content: Record<string, unknown>) => {
    setSaving("saving");
    try {
      const saved = await apiFetch("save-personal-notes", {
        ...at,
        content,
        client_at: new Date().toISOString(),
      });
      queryClient.setQueryData(keys.personalNotes(at.meeting_id), saved);
      setSaving("saved");
    } catch {
      setSaving("failed");
    }
  };
  const editor = useEditor({
    extensions: [
      Document,
      Paragraph,
      Text,
      HardBreak,
      Bold,
      Italic,
      Heading.configure({ levels: [1, 2, 3] }),
      BulletList,
      OrderedList,
      ListItem,
      ListKeymap,
      UndoRedo,
      Placeholder.configure({ placeholder: "Write notes" }),
    ],
    ...(initial ? { content: initial } : {}),
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "page-editor min-h-48 text-sm outline-none",
        "aria-label": "Your notes",
        "aria-describedby": "notes-private",
      },
    },
    onUpdate: ({ editor: e }) => {
      setSaving("waiting");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(e.getJSON()), SETTLE_MS);
    },
    onBlur: ({ editor: e }) => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      timer.current = null;
      void save(e.getJSON());
    },
  });
  // The save as it is now, which the flush on leaving calls.
  const saveNow = useRef(save);
  useLayoutEffect(() => {
    saveNow.current = save;
  });
  useEffect(
    () => () => {
      if (timer.current && editor) {
        clearTimeout(timer.current);
        void saveNow.current(editor.getJSON());
      }
    },
    [editor],
  );
  return (
    <div className="flex flex-col gap-2">
      <EditorContent editor={editor} />
      <p id="notes-private" className="text-xs text-muted-foreground">
        {saving === "failed"
          ? "Your notes could not be saved. They are kept here; keep typing to try again."
          : saving === "waiting" || saving === "saving"
            ? "Saving…"
            : "Only you can see your notes."}
      </p>
    </div>
  );
}
