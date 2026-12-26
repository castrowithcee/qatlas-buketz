import { isEditable } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import { Thumbnail } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/file-value";
import type { AppEntry } from "@/lib/apps";
import { Icon } from "../icons";
import type { ChangedPlace } from "./change-value";
import { useAppScene } from "./data";
import { FieldEditor } from "./field-editor";
import { useKnownEntry, type KnownEntry } from "./known";
import type { BlockOf } from "./types";
import { AppValue, soleImage, useImageSource } from "./value";
import { shownEntry, shownField } from "./values";

/** The blocks of a page of kind list that are about the entry which is chosen there. */

export const ENTRY_PLACE: ChangedPlace = { blockId: null };

/** Of the fields that the app marks as editable those that there is an input for. */
export function useMarked(editable: readonly string[] | undefined): string[] {
  const { fields } = useAppScene();
  return (editable ?? []).filter((id) => {
    const field = shownField(id, fields);
    return field && isEditable(field);
  });
}

/** The same, but none as long as nothing can be changed. */
export function useEditable(editable: readonly string[] | undefined): string[] {
  const { data } = useAppScene();
  const marked = useMarked(editable);
  return data.edit ? marked : [];
}

const LABEL = "text-muted text-[0.8125rem] wrap-anywhere";

/** The value of a field with its name, or its input. */
export function LabelledValue({
  place,
  known,
  fieldId,
  isMarked,
  large = false,
}: {
  place: ChangedPlace;
  known: KnownEntry;
  fieldId: string;
  /** See useMarked. */
  isMarked: boolean;
  large?: boolean;
}) {
  const { data, fields } = useAppScene();
  const { entry } = known;
  if (isMarked && data.edit && entry.state) {
    // Nothing that is entered goes on to another entry.
    return <FieldEditor key={entry.id} {...{ place, known, fieldId }} />;
  }
  const shown = shownEntry(entry, [fieldId], fields);
  const [field] = shown.fields;
  if (!field) return null;
  return (
    <dl className="min-w-0">
      <dt className={LABEL}>{field.name}</dt>
      <dd
        className={`mt-0.5 min-w-0 wrap-anywhere ${large ? "text-2xl leading-8 font-semibold" : "text-base font-medium"}`}
      >
        <AppValue blockId={place.blockId} shown={shown} field={field} />
      </dd>
      {isMarked && !data.edit && data.editableNote && (
        <dd className="text-muted mt-1 flex min-w-0 items-center gap-1.5 text-xs">
          <Icon name="edit" className="size-3 shrink-0" />
          <span className="min-w-0 wrap-anywhere">{data.editableNote}</span>
        </dd>
      )}
    </dl>
  );
}

/** One field, and an image as large as there is room. */
export function FieldBlock({
  block: { fieldId, large, editable },
  entry: chosen,
}: {
  block: BlockOf<"field">;
  entry: AppEntry;
}) {
  const { fields } = useAppScene();
  const known = useKnownEntry(null, chosen.id) ?? { entry: chosen, round: 0 };
  const { entry } = known;
  const isMarked = useMarked(editable ? [fieldId] : []).length > 0;
  const sourceOf = useImageSource(null, entry.id);
  const shown = shownEntry(entry, [fieldId], fields);
  const [field] = shown.fields;
  if (!field) return null;
  const image = field.type === "file" ? soleImage(shown, field) : null;
  if (image) {
    return (
      <div className="bg-raise rounded-content relative min-h-[max(10rem,calc(var(--h,2)*2.75rem))] flex-1 overflow-hidden">
        <Thumbnail
          file={image}
          source={sourceOf(image)}
          alt={`${field.name}: ${image.name}`}
          fallback={
            <div className="p-3">
              <AppValue blockId={null} shown={shown} field={field} />
            </div>
          }
          className="absolute inset-0 size-full object-contain!"
        />
      </div>
    );
  }
  return (
    <LabelledValue
      place={ENTRY_PLACE}
      {...{ known, fieldId, isMarked, large }}
    />
  );
}

/** The names of what the entry is linked with. The app tells nothing else of them. */
export function LinkedBlock({
  block: { fieldId },
  entry,
}: {
  block: BlockOf<"linked">;
  entry: AppEntry;
}) {
  const { fields } = useAppScene();
  const name = fields[fieldId]?.name;
  const links = [entry.values[fieldId] ?? []].flat().map(String);
  return (
    <div className="min-w-0">
      <h2 className={LABEL}>{name}</h2>
      {links.length === 0 ? (
        <p className="text-muted mt-0.5 text-sm">Keine Einträge.</p>
      ) : (
        <ul
          aria-label={name}
          className="border-rule divide-rule mt-1 divide-y border-y"
        >
          {links.map((link, at) => (
            <li
              key={at}
              className="flex min-h-11 min-w-0 items-center gap-3 px-2 py-2 font-[550]"
            >
              <Icon name="link" className="text-muted size-4 shrink-0" />
              <span className="min-w-0 wrap-anywhere">{link}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
