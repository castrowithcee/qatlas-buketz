import { useEffect, useRef } from "react";
import { Notice } from "../form";
import { Sheet } from "../sheet";
import { UndoHost } from "../undo";
import { leftText, type ChangedPlace } from "./change-value";
import { useAppScene } from "./data";
import { LabelledValue } from "./entry-blocks";
import { useKnownEntry } from "./known";
import { UnsavedInputs } from "./unsaved";
import { nameOf, shownEntry } from "./values";

/**
 * All that a view shows of one of its entries, where a line or a card has no room for it, with inputs for what can be
 * changed there.
 */
export function EntrySheet({
  place,
  entryId,
  fieldIds,
  marked,
  editable,
  isGone,
  onClose,
}: {
  place: ChangedPlace;
  /** One that the view has told. */
  entryId: string;
  /** The one that names it first. */
  fieldIds: string[];
  /** See useMarked, and those that can be changed now. */
  marked: string[];
  editable: string[];
  /** A change has taken it out of the view. */
  isGone: boolean;
  onClose: () => void;
}) {
  const { fields } = useAppScene();
  const known = useKnownEntry(place.blockId, entryId)!;
  const [first] = fieldIds;
  const left = useRef<HTMLDivElement>(null);
  // What had the focus is gone with the inputs.
  useEffect(() => {
    if (isGone) left.current!.focus();
  }, [isGone]);
  return (
    <Sheet
      title={nameOf(shownEntry(known.entry, fieldIds, fields))}
      onClose={onClose}
      footer={null}
      full
    >
      <UnsavedInputs
        place={place}
        shownId={isGone ? null : entryId}
        editable={editable}
        onlyId={entryId}
      />
      {isGone ? (
        <div ref={left} tabIndex={-1} className="focus:outline-none">
          <Notice>{`Deine Änderung ist gespeichert. ${leftText(place)}`}</Notice>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {fieldIds
            .filter((id) => id !== first || marked.includes(id))
            .map((id) => (
              <LabelledValue
                key={id}
                isMarked={marked.includes(id)}
                {...{ place, known, fieldId: id }}
              />
            ))}
        </div>
      )}
      {/* The one of the page lies behind the sheet. */}
      {editable.length > 0 && <UndoHost inSheet />}
    </Sheet>
  );
}
