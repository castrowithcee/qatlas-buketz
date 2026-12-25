import type { AppEntry } from "@/lib/apps";
import { Thumbnail } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/file-value";
import { Icon } from "../icons";
import { useAppScene } from "./data";
import type { BlockOf } from "./types";
import { AppValue, soleImage, useImageSource } from "./value";
import { shownEntry } from "./values";

/** The blocks of a page of kind list that are about the entry which is chosen there. */

const LABEL = "text-muted text-[0.8125rem] wrap-anywhere";

/** One field with its name, and an image as large as there is room. */
export function FieldBlock({
  block: { fieldId, large },
  entry,
}: {
  block: BlockOf<"field">;
  entry: AppEntry;
}) {
  const { fields } = useAppScene();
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
    <dl className="min-w-0">
      <dt className={LABEL}>{field.name}</dt>
      <dd
        className={`mt-0.5 min-w-0 wrap-anywhere ${large ? "text-2xl leading-8 font-semibold" : "text-base font-medium"}`}
      >
        <AppValue blockId={null} shown={shown} field={field} />
      </dd>
    </dl>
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
