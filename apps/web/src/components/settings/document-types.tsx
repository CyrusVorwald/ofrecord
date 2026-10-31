import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { documentTypeList } from "@/lib/tables";
import { useUndoableWrite } from "@/lib/writes";
import { SettingRow } from "./setting-row";
import { useOfflineReason } from "./settings-layout";

type DocumentType = Output<"list-document-types">["items"][number];
const sends = { yes: "Outside people may send", no: "Only this organization" } as const;
type Sends = keyof typeof sends;

/**
 * Which document types outside participants may send unasked (wave 7, ET-10; review B2), as their
 * emailed pages offer them: a type marked so, a performance report, never one only the
 * Organization holds unless chosen, a new type included (final review ET-10). A row each, what holds in its line and the choice at its end,
 * saved as chosen with Undo; a reader who may not change them reads the lines alone.
 */
export function DocumentTypesSection({ manages }: { manages: boolean }) {
  const types = useSuspenseQuery(documentTypeList).data.items.filter((t) => !t.archived_at);
  if (!types.length) return null;
  return (
    <Section title="Document types">
      <div className="flex flex-col">
        {types.map((t) => (
          <DocumentTypeRow key={t.slug} type={t} manages={manages} />
        ))}
      </div>
    </Section>
  );
}

function DocumentTypeRow({ type, manages }: { type: DocumentType; manages: boolean }) {
  const offline = useOfflineReason();
  const save = useUndoableWrite("update-document-type", {
    invalidates: [documentTypeList.queryKey],
    undo: (input) => ({
      title: input.outside
        ? `Outside people may send ${type.name}`
        : `Only this organization sends ${type.name}`,
      revert: (send) => send("update-document-type", { slug: type.slug, outside: !input.outside }),
    }),
  });
  const current: Sends = type.outside ? "yes" : "no";
  const id = `document-type-${type.slug}`;
  return (
    <SettingRow
      id={`${id}-row`}
      controlId={id}
      label={type.name}
      line={
        type.outside
          ? "Outside participants' emailed pages offer it."
          : "Outside participants never send it."
      }
      control={
        manages && (
          <NativeSelect
            id={id}
            aria-describedby={offline ? `${id}-row-line ${offline}` : `${id}-row-line`}
            value={current}
            disabled={save.isPending}
            onChange={(event) =>
              save.mutate({ slug: type.slug, outside: event.target.value === "yes" })
            }
            data-touch
            className="w-full"
          >
            {(Object.keys(sends) as Sends[]).map((s) => (
              <NativeSelectOption key={s} value={s}>
                {sends[s]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )
      }
      error={save.error}
    />
  );
}
