import type { ViewRow } from "@ofrecord/schemas";
import type { QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import { Field, FieldError, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { ScrollStrip } from "@ofrecord/ui/components/scroll-strip";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { ErrorMessage } from "@/components/error-message";
import { ConditionChips } from "@/components/query/condition-chips";
import { countedFieldsOf, FieldMenu, joined } from "@/components/query/field-menu";
import { SearchField } from "@/components/search-field";
import { tabLink } from "@/components/tab-link";
import { useViewFollows } from "@/lib/follows";
import { uuidv7 } from "@/lib/ids";
import { useRecordQueryFields } from "@/lib/query-fields";
import { useSession } from "@/lib/session";
import { views } from "@/lib/tables";
import { useRecordValueCounts } from "@/lib/value-counts";
import { useViewWrites } from "@/lib/views";

/** A Records View's list: the Object's Records its filter keeps. */
export interface RecordListState {
  viewId: string | null;
  filter: QueryFilter | undefined;
}

export const recordViews = (projectId: string, objectId: string) =>
  views.listOptions({ project_id: projectId, target: "records", object_id: objectId, limit: 200 });

const same = (a: QueryFilter | undefined, b: QueryFilter | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Views over an Object's Records (docs/client-architecture.md, Views), as Linear keeps views over
 * projects beside its views over issues: All and each saved View as tabs, a Filter of the Object's
 * Attributes with its chips, and, once the filter differs from the View's, Save as new view and,
 * for whoever may change it, Save changes.
 */
export function RecordViewsBar({
  projectId,
  objectId,
  state,
  onChange,
  definition,
  search,
  actions,
  titleAttributeId = null,
}: {
  projectId: string;
  objectId: string;
  state: RecordListState;
  onChange: (state: RecordListState) => void;
  /** The order and columns shown, which a new View saves with its filter (`recordDefinition`). */
  definition: Omit<ViewRow["definition"], "filter">;
  /** The search, bound to the address's `q`. */
  search?: {
    value: string | undefined;
    onChange: (q: string | undefined, replace: boolean) => void;
    label: string;
  };
  /** At the end of the filter row: the display and New record, as Attio's toolbar ends. */
  actions?: ReactNode;
  /** The Attribute the Object names its records by, which decides whether Name is its own field. */
  titleAttributeId?: string | null;
}) {
  const session = useSession();
  const saved = useQuery(recordViews(projectId, objectId)).data?.items ?? [];
  const { fields, fieldOf } = useRecordQueryFields(objectId, true, titleAttributeId);
  const writes = useViewWrites(projectId, session);
  const [choosing, setChoosing] = useState(false);
  const countOf = useRecordValueCounts(objectId, state.filter, countedFieldsOf(fields), choosing);
  const current = saved.find((v) => v.id === state.viewId) ?? null;
  const changed = !same(state.filter, current?.definition.filter);
  const open = (view: ViewRow | null) =>
    onChange({ viewId: view?.id ?? null, filter: view?.definition.filter });
  const saveAs = (name: string) => {
    const id = uuidv7();
    writes.create.mutate({
      project_id: projectId,
      id,
      name,
      target: "records",
      object_id: objectId,
      definition: {
        ...definition,
        ...(state.filter ? { filter: state.filter } : {}),
      },
    });
    onChange({ ...state, viewId: id });
  };
  return (
    <div className="flex flex-col gap-2">
      {/* Tabs once a View exists; All alone would offer nothing to choose. */}
      <div
        className={`flex flex-wrap items-center gap-x-4 gap-y-1 ${saved.length || changed ? "border-b" : "hidden"}`}
      >
        <ScrollStrip
          render={<nav aria-label="Record views" />}
          className={`items-center gap-4 ${saved.length ? "" : "hidden"}`}
        >
          {[{ id: null, name: "All" } as const, ...saved].map((view) => (
            <button
              key={view.id ?? "all"}
              type="button"
              aria-current={view.id === state.viewId ? "page" : undefined}
              onClick={() => open(view.id === null ? null : (view as ViewRow))}
              className={`${tabLink} max-w-48 shrink-0`}
            >
              <span className="truncate">{view.name}</span>
            </button>
          ))}
        </ScrollStrip>
        {current && !changed && <FavouriteToggle projectId={projectId} view={current} />}
        {changed && (
          <div className="ml-auto flex items-center gap-1">
            {current?.may_change && (
              <Button
                variant="ghost"
                size="sm"
                touch
                onClick={() =>
                  writes.update.mutate({
                    project_id: projectId,
                    view_id: current.id,
                    expected_updated_at: current.updated_at,
                    definition: savedDefinition(current.definition, state.filter),
                  })
                }
              >
                Save changes
              </Button>
            )}
            <SaveAsNewView onSave={saveAs} />
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {search && <SearchField {...search} />}
        <FieldMenu
          fields={fields}
          onAdd={(condition) => onChange({ ...state, filter: joined(state.filter, condition) })}
          countOf={countOf}
          onOpenChange={setChoosing}
        />
        <ConditionChips
          tree={state.filter}
          fieldOf={fieldOf}
          onChange={(filter) => onChange({ ...state, filter })}
        />
        {state.filter && (
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={() => onChange({ ...state, filter: undefined })}
          >
            Clear filters
          </Button>
        )}
        {actions && <div className="ml-auto flex items-center gap-1">{actions}</div>}
      </div>
      {(writes.create.error ?? writes.update.error) && (
        <ErrorMessage error={writes.create.error ?? writes.update.error} />
      )}
    </div>
  );
}

/** A saved View of Records kept in the sidebar's Favorites, or not, as Linear's star toggles it. */
function FavouriteToggle({ projectId, view }: { projectId: string; view: ViewRow }) {
  const follows = useViewFollows(projectId, view.id);
  return (
    <Button
      variant="ghost"
      size="sm"
      touch
      onClick={follows.toggleFavourite}
      className="ml-auto text-muted-foreground"
    >
      {follows.favourite ? "Remove from favorites" : "Add to favorites"}
    </Button>
  );
}

/**
 * A View's definition with the filter shown, or none when the reader cleared it, so the list reads
 * the same as the View it was saved as and is no longer changed (review B1).
 */
function savedDefinition(definition: ViewRow["definition"], filter: QueryFilter | undefined) {
  const { filter: _was, ...rest } = definition;
  return filter ? { ...rest, filter } : rest;
}

/**
 * Save as new view: the name asked beside its control, a sheet on a phone, so Escape cancels and
 * nothing in the bar is cut off (wave 7, inline-reveal phase 3); a name left empty is said at the
 * field, the one problem the browser knows before sending (IN-4).
 */
function SaveAsNewView({ onSave }: { onSave: (name: string) => void }) {
  const [naming, setNaming] = useState(false);
  const [unnamed, setUnnamed] = useState(false);
  const nameId = useId();
  const nameField = useRef<HTMLInputElement>(null);
  const save = () => {
    const name = nameField.current?.value.trim();
    if (!name) {
      setUnnamed(true);
      return nameField.current?.focus();
    }
    onSave(name);
    setNaming(false);
  };
  return (
    <AnchoredForm
      open={naming}
      onOpenChange={(open) => {
        setUnnamed(false);
        setNaming(open);
      }}
      trigger={
        <Button variant="ghost" size="sm" touch>
          Save as new view
        </Button>
      }
      title="Save as new view"
      act="Save view"
      pending={false}
      form={{ handleSubmit: save }}
    >
      <Field>
        <FieldLabel htmlFor={nameId}>Name</FieldLabel>
        <Input
          ref={nameField}
          id={nameId}
          name="name"
          className="max-md:h-11"
          aria-invalid={unnamed || undefined}
          aria-describedby={unnamed ? `${nameId}-problem` : undefined}
          onChange={() => setUnnamed(false)}
        />
        {unnamed && <FieldError id={`${nameId}-problem`}>Name the view to save it.</FieldError>}
      </Field>
    </AnchoredForm>
  );
}
