import { formulaPieces, type FormulaPlace } from "@/lib/formulas";
import { EXAMPLE_TABLE } from "@/lib/formulas/example";
import { Icon } from "../icons";
import { chipLook } from "./chip";
import type { Outcome } from "./result";
import { classOf } from "./state";
import type { Choice } from "./suggest";

/** A formula to be read, with the look that it has where it is written. */
function FormulaText({ text, place }: { text: string; place: FormulaPlace }) {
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

function EntryValue({ name, outcome }: { name: string; outcome: Outcome }) {
  const text = {
    none: null,
    "no-entry": null,
    loading: "wird geladen …",
    failed: "nicht geladen",
    hidden: "Keine Berechtigung",
    error: "Fehler",
    value: outcome.status === "value" ? outcome.text || "leer" : "",
  }[outcome.status];
  return (
    text && (
      <p className="wrap-anywhere">
        In „{name}“: <strong className="font-semibold">{text}</strong>
      </p>
    )
  );
}

/** What a field or a function is, with an example of it. */
export function Explanation({
  choice,
  entryName,
  outcome,
}: {
  choice: Choice | null;
  /** The entry that the formula is tried with. */
  entryName: string;
  /** Of a field in this entry. */
  outcome: Outcome;
}) {
  if (!choice) {
    return (
      <p className="text-muted">
        Wähl ein Feld oder eine Funktion, dann steht hier, was sie tut.
      </p>
    );
  }
  if (choice.kind === "variable") {
    return (
      <>
        <p className="font-semibold wrap-anywhere">{choice.label}</p>
        <p className="text-muted">
          Variable aus LET. Sie gilt nur in dieser Formel.
        </p>
      </>
    );
  }
  if (choice.kind === "field") {
    const { path, field, detail } = choice;
    return (
      <>
        <p className="font-semibold wrap-anywhere">{field.name}</p>
        <p className="text-muted wrap-anywhere">
          {path.length > 1
            ? `Feld des verknüpften Eintrags. Typ: ${detail}`
            : `Feld vom Typ ${detail}`}
        </p>
        <EntryValue name={entryName} outcome={outcome} />
      </>
    );
  }
  const { syntax, description, examples } = choice.definition;
  const [example] = examples;
  return (
    <>
      <p className="formula-syntax">{syntax}</p>
      <p>{description}</p>
      {example && (
        <div>
          <p className="text-muted">Beispiel</p>
          <p className="formula-example">
            <FormulaText text={example.formula} place={EXAMPLE_TABLE} />
          </p>
          <p className="wrap-anywhere">
            <span className="text-muted">Ergibt</span> {example.result}
          </p>
        </div>
      )}
    </>
  );
}
