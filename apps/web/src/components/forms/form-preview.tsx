import type { FormSchema } from "@ofrecord/schemas";
import { IntakeFields } from "@/components/case/intake-form";
import { Section } from "@/components/section";
import type { SavedTo } from "@/lib/intake";

/** What a field with no label is called where its label would show. */
export const UNNAMED = "Unnamed field";

/**
 * The form as a requester sees it on the new case page, drawn by the same controls from the schema
 * as it stands, with nothing to send: Typeform's live preview (docs/client-architecture.md, Forms).
 */
export const FormPreview = ({
  schema,
  attributes,
  level,
}: {
  schema: FormSchema;
  /** What its fields save to, which names the object a record field chooses from. */
  attributes: readonly SavedTo[];
  level: 2 | 3;
}) => (
  <Section
    title="Preview"
    level={level}
    className="flex flex-col gap-3 xl:sticky xl:top-6 xl:w-96 xl:shrink-0"
  >
    <IntakeFields
      schema={{
        ...schema,
        fields: schema.fields.map((f) => ({ ...f, label: f.label || UNNAMED })),
      }}
      attributes={attributes}
      idOf={(slug) => `preview-${slug}`}
    />
  </Section>
);
