import { formulaPieces, type FormulaPlace } from "@/lib/formulas";
import { Icon } from "../icons";
import { chipLook, classOf } from "./chip";

/** A formula to be read, with the look that it has where it is written. */
export function FormulaText({
  text,
  place,
}: {
  text: string;
  place: FormulaPlace;
}) {
  return formulaPieces(text, place).map((piece) => {
    const part = text.slice(piece.start, piece.end);
    if (piece.kind !== "field" || piece.path.length === 0) {
      return (
        <span key={piece.start} className={classOf(piece) ?? undefined}>
          {part}
        </span>
      );
    }
    const ids = piece.path.map(({ fieldId }) => fieldId);
    const { icon, label } = chipLook(place, ids, false);
    return (
      <span key={piece.start} className="formula-chip">
        {icon && <Icon name={icon} className="" />}
        {label}
      </span>
    );
  });
}
