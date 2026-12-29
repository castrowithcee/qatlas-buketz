import type { ReactNode } from "react";
import { Icon } from "@/app/_ui/icons";
import { itemTitle, itemTitleLine } from "@/app/_ui/property";
import type { BaseEntry } from "@/lib/bases";
import { cellId } from "./cell-editor";
import { entryName, isEditable } from "./entry-text";
import { useSource } from "./source";
import { WithoutAccountSign } from "./without-account-sign";
import type { EntryField } from "./types";
import { useEdited, type Shown } from "./value-host";

/** The name of an entry in a table, which opens it. */
export function NameCellValue({
  onOpen,
  ...shown
}: Omit<Shown, "labelled"> & { onOpen: () => void }) {
  const { canEdit } = useSource();
  const { entry, field, within } = shown;
  const at = cellId(entry.id, field.id, within);
  return canEdit && isEditable(field) ? (
    <EditedName {...shown} at={at} onOpen={onOpen} />
  ) : (
    <NameLink entry={entry} at={at} onOpen={onOpen} />
  );
}

type Named = Pick<BaseEntry, "values" | "withoutAccount">;
/** What a name reads, with a value that is not in the entry yet. */
const withValue = (
  { withoutAccount }: BaseEntry,
  { id }: EntryField,
  value: unknown,
): Named => ({
  values: { [id]: value } as BaseEntry["values"],
  withoutAccount,
});

const nameButton =
  "hover:bg-active rounded-control min-h-target -mx-1 flex min-w-0 flex-1 items-center gap-1 px-1 text-left wrap-break-word focus-visible:-outline-offset-2";

function NameLink({
  entry,
  at,
  mark,
  onOpen,
  onEdit,
}: {
  entry: Named;
  at: string;
  mark?: ReactNode;
  onOpen: () => void;
  /** Undefined where the name cannot be changed. */
  onEdit?: () => void;
}) {
  const { fields, people } = useSource();
  return (
    <button
      type="button"
      data-cell={at}
      data-tip="Eintrag öffnen"
      aria-description="Eintrag öffnen"
      aria-haspopup="dialog"
      aria-keyshortcuts={onEdit && "F2"}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key !== "F2" || !onEdit) return;
        event.preventDefault();
        onEdit();
      }}
      className={nameButton}
    >
      <span className="line-clamp-2 min-w-0 flex-1">
        {entryName(entry, fields, people)}
      </span>
      <WithoutAccountSign entry={entry} />
      {mark}
    </button>
  );
}

/** With a button of its own for the input, because the name is taken. The keys reach it with F2. */
function EditedName({
  at,
  onOpen,
  ...shown
}: Omit<Shown, "labelled"> & { at: string; onOpen: () => void }) {
  const { field } = shown;
  const { fields, people } = useSource();
  const { value, mark, button } = useEdited(shown);
  const entry = withValue(shown.entry, field, value);
  return (
    <div className="flex w-full min-w-0 items-center gap-1">
      <NameLink
        entry={entry}
        at={at}
        mark={mark}
        onOpen={onOpen}
        onEdit={button.onClick}
      />
      <button
        {...button}
        aria-label={`${button["data-tip"]}: ${entryName(entry, fields, people)}`}
        aria-description={undefined}
        tabIndex={-1}
        // Its room stays free, so that nothing moves when it shows.
        className="text-muted hover:bg-hover hover:text-fg rounded-control flex size-[32px] shrink-0 items-center justify-center pointer-coarse:size-[44px] pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100"
      >
        <Icon name="edit" />
      </button>
    </div>
  );
}

/** The name as the heading of the open entry, which opens as an input for who may change it. */
export function NameHeading({ entry }: { entry: BaseEntry }) {
  const { canEdit, fields, people } = useSource();
  const field = fields[0]!;
  return canEdit && isEditable(field) ? (
    <EditedHeading entry={entry} field={field} />
  ) : (
    <h2 className={`min-w-0 wrap-anywhere ${itemTitle} ${itemTitleLine}`}>
      {entryName(entry, fields, people)}
    </h2>
  );
}

function EditedHeading({
  entry,
  field,
}: {
  entry: BaseEntry;
  field: EntryField;
}) {
  const { fields, people } = useSource();
  const { value, mark, button } = useEdited({ entry, field });
  return (
    <h2 className={`min-w-0 ${itemTitle}`}>
      <button
        {...button}
        data-cell={cellId(entry.id, field.id)}
        className={`hover:bg-raise rounded-control min-h-target -ml-2 flex w-[calc(100%+0.5rem)] cursor-text items-start gap-1 px-2 text-left ${itemTitleLine}`}
      >
        <span className="min-w-0 flex-1 wrap-anywhere">
          {entryName(withValue(entry, field, value), fields, people)}
        </span>
        {mark}
      </button>
    </h2>
  );
}
