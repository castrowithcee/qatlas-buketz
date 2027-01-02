"use client";

import { typeSign } from "@/app/_ui/field-table";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { conversionStateText } from "@/app/_ui/base-conversion-text";
import { Check, Select } from "@/app/_ui/choice";
import { Button } from "@/app/_ui/button";
import { BASE_FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { Notice } from "@/app/_ui/form";
import { BASE_CONVERSIONS } from "@/lib/fields/conversion-rules";
import type { BaseFieldType } from "@/lib/fields/value";
import {
  convertFieldAction,
  previewConversionAction,
  type ShownConversion,
} from "../../../../conversion-actions";
import type { Place, ShownField } from "./types";

const SELF_FILLED =
  "Dieses Feld füllt sich aus dem Eintrag und lässt sich nicht umwandeln. Für eigene Werte lege ein neues Feld an.";

const FIXED: Partial<Record<BaseFieldType, string>> = {
  link: "Eine Verknüpfung lässt sich nicht umwandeln, weil dort Einträge statt Werte stehen. Lege für anderes ein neues Feld an.",
  lookup:
    "Ein Wert aus Verknüpfung lässt sich nicht umwandeln, weil er aus einem anderen Feld gelesen wird. Wandle dort das Feld um.",
  formula:
    "Eine Formel lässt sich nicht umwandeln, weil sie ihre Werte berechnet. Was sie ergibt, änderst du in der Formel.",
  file: "Ein Dateifeld lässt sich nicht umwandeln, weil es Dateien statt Werte enthält. Lege für anderes ein neues Feld an.",
  button:
    "Ein Knopf lässt sich nicht umwandeln, weil er keinen Wert enthält. Lege für anderes ein neues Feld an.",
  person:
    "Ein Personenfeld lässt sich nicht umwandeln, weil eine Kopie des Namens ein gelöschtes Konto überdauern würde. Lege für anderes ein neues Feld an.",
  created_at: SELF_FILLED,
  updated_at: SELF_FILLED,
  created_by: SELF_FILLED,
  updated_by: SELF_FILLED,
};

const BLOCKED =
  "Einige Werte wurden nach der Vorschau geschrieben und ließen sich nur mit Verlust umwandeln. Trage bei den Einträgen, in denen dieses Feld leer erscheint, den Wert neu ein. Dann geht es weiter.";

/** Stays focusable while it cannot act, a disabled one would drop the focus. */
const BLOCKABLE = "aria-disabled:opacity-60";

const FAILED = "Das hat nicht geklappt. Versuche es erneut.";

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString("de-DE")} ${n === 1 ? one : many}`;

/** Changing the type of a field: choose the target, look at the preview, confirm. */
export function ConvertSection({
  place,
  field,
}: {
  place: Place;
  field: ShownField;
}) {
  const [to, setTo] = useState("");
  const [preview, setPreview] = useState<ShownConversion | null>(null);
  const [error, setError] = useState<string>();
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<BaseFieldType>();
  const heading = useRef<HTMLHeadingElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const choice = useRef<HTMLDivElement>(null);
  useEffect(() => heading.current?.focus(), [preview]);
  useEffect(() => {
    if (done) status.current?.focus();
  }, [done]);

  const { conversion } = field;
  const targets = field.targets ?? BASE_CONVERSIONS[field.type];
  const lost = preview?.values.notConvertible ?? 0;
  const said = conversion
    ? conversionStateText(conversion)
    : done && `In ${BASE_FIELD_TYPE_LABELS[done]} umgewandelt.`;

  /** `run` returns what to show, so that its buttons act as soon as they are there. */
  async function ask(run: () => Promise<() => void>) {
    if (pending) return;
    setPending(true);
    setError(undefined);
    const answer = await run().catch(() => () => setError(FAILED));
    setPending(false);
    answer();
  }
  const show = (next: ShownConversion | null) => {
    setPreview(next);
    setConfirmed(false);
  };
  const asked = { place, fieldId: field.id };

  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      // It lies in the form of the field, which Enter would save and close.
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          (event.target as Element).matches("input, select")
        ) {
          event.preventDefault();
        }
      }}
    >
      {/* Not hidden while empty: a live region has to be there before its text. */}
      <p
        ref={status}
        role="status"
        tabIndex={-1}
        className={said ? "font-medium" : "sr-only"}
      >
        {said}
      </p>
      {conversion?.status === "blocked" && <p>{BLOCKED}</p>}
      {!conversion && targets.length === 0 && (
        <p className="text-muted">{FIXED[field.type]}</p>
      )}
      {!conversion && targets.length > 0 && (
        <details>
          <summary className="min-h-target flex cursor-pointer items-center underline">
            Typ umwandeln
          </summary>
          <div className="flex min-w-0 flex-col gap-3">
            <div ref={choice} className="flex flex-col items-start gap-2">
              <div className="self-stretch">
                <Select
                  label="Neuer Typ"
                  value={to}
                  empty="Bitte wählen"
                  onChange={(event) => {
                    setTo(event.target.value);
                    setError(undefined);
                    setDone(undefined);
                    show(null);
                  }}
                  options={targets.map((id) => ({
                    id,
                    name: BASE_FIELD_TYPE_LABELS[id],
                    sign: typeSign(id),
                  }))}
                />
              </div>
              <Button
                className={BLOCKABLE}
                aria-disabled={pending || to === ""}
                onClick={() => {
                  if (to === "") return;
                  void ask(async () => {
                    const state = await previewConversionAction({
                      ...asked,
                      type: to as BaseFieldType,
                    });
                    return () =>
                      state.status === "ok"
                        ? show(state.preview)
                        : setError(state.message);
                  });
                }}
              >
                Vorschau ansehen
              </Button>
            </div>
            {error && <Notice tone="error">{error}</Notice>}
            {preview && (
              <section
                aria-label="Vorschau"
                className="flex min-w-0 flex-col gap-3 wrap-anywhere"
              >
                <h3
                  ref={heading}
                  tabIndex={-1}
                  className="font-semibold focus-visible:outline-2"
                >
                  Vorschau: Umwandlung in {BASE_FIELD_TYPE_LABELS[preview.type]}
                </h3>
                <Preview preview={preview} />
                {lost > 0 && (
                  <Check
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  >
                    Ja, {count(lost, "Wert geht", "Werte gehen")} verloren
                  </Check>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    className={BLOCKABLE}
                    look="primary"
                    aria-disabled={pending || (lost > 0 && !confirmed)}
                    onClick={() => {
                      if (lost > 0 && !confirmed) return;
                      void ask(async () => {
                        const state = await convertFieldAction({
                          ...asked,
                          type: preview.type,
                          state: preview.state,
                          emptied: lost,
                        });
                        return () => {
                          if (state.status === "started") {
                            setDone(preview.type);
                            setTo("");
                            show(null);
                          } else {
                            setError(state.message);
                            if (state.preview) show(state.preview);
                          }
                        };
                      });
                    }}
                  >
                    Umwandeln
                  </Button>
                  <Button
                    className={BLOCKABLE}
                    aria-disabled={pending}
                    onClick={() => {
                      show(null);
                      choice.current?.querySelector("select")?.focus();
                    }}
                  >
                    Abbrechen
                  </Button>
                </div>
              </section>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

/** A list that scrolls in itself, reachable with the keyboard. */
function Listed({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h4 className="font-semibold">{title}</h4>
      <ul
        aria-label={title}
        tabIndex={0}
        className="border-line rounded-box divide-line max-h-40 divide-y overflow-y-auto border *:p-2"
      >
        {children}
      </ul>
    </div>
  );
}

function Options({
  title,
  options,
}: {
  title: string;
  options: ShownConversion["newOptions" | "reactivatedOptions"];
}) {
  if (options.total === 0) return null;
  const more = options.total - options.names.length;
  return (
    <Listed title={`${title}: ${options.total.toLocaleString("de-DE")}`}>
      {options.names.map((name) => (
        <li key={name}>{name}</li>
      ))}
      {more > 0 && <li>Weitere: {more.toLocaleString("de-DE")}</li>}
    </Listed>
  );
}

function Preview({ preview }: { preview: ShownConversion }) {
  const {
    values,
    changes,
    losses,
    newOptions,
    deactivatedOptions,
    defaultValue,
    formulas,
    views,
  } = preview;
  /** The preview has numbers with a point, as the API does. */
  const written = (text: string) =>
    preview.type === "number" ? text.replace(".", ",") : text;
  return (
    <>
      {values.total === 0 ? (
        <p>Das Feld hat noch keine Werte.</p>
      ) : (
        <ul aria-label="Werte" className="flex flex-col gap-1">
          {values.unchanged > 0 && (
            <li>
              {count(values.unchanged, "Wert bleibt", "Werte bleiben")} gleich
            </li>
          )}
          {values.changed > 0 && (
            <li>
              {count(values.changed, "Wert sieht", "Werte sehen")} danach anders
              aus
            </li>
          )}
          {values.notConvertible > 0 && (
            <li className="font-semibold">
              {count(values.notConvertible, "Wert geht", "Werte gehen")}{" "}
              verloren
            </li>
          )}
          {values.trashed > 0 && (
            <li>
              Mitgezählt: {count(values.trashed, "Wert", "Werte")} im Papierkorb
              {values.trashedNotConvertible > 0 &&
                `, davon gehen ${values.trashedNotConvertible.toLocaleString("de-DE")} verloren`}
            </li>
          )}
        </ul>
      )}
      {changes.length > 0 && (
        <Listed title="Beispiele, die anders aussehen">
          {changes.map(({ text, newText }) => (
            <li key={text} className="whitespace-pre-wrap">
              Vorher: {text}
              <br />
              Nachher: {written(newText)}
            </li>
          ))}
        </Listed>
      )}
      {losses.length > 0 && (
        <Listed title="Beispiele, die verloren gehen">
          {losses.map(({ id, name, text }) => (
            <li key={id} className="whitespace-pre-wrap">
              <span className="font-medium">{name ?? "Ohne Namen"}</span>
              <br />
              Vorher: {text}
              <br />
              Nachher: leer
            </li>
          ))}
        </Listed>
      )}
      <Options title="Neue Optionen" options={newOptions} />
      {newOptions.trashedOnly > 0 && (
        <p>
          {count(
            newOptions.trashedOnly,
            "neue Option kommt",
            "neue Optionen kommen",
          )}{" "}
          nur aus Werten im Papierkorb. Die Namen sehen danach alle, die das
          Feld sehen.
        </p>
      )}
      <Options
        title="Wieder aktive Optionen"
        options={preview.reactivatedOptions}
      />
      {deactivatedOptions > 0 && (
        <p>
          {count(deactivatedOptions, "Option lässt", "Optionen lassen")} sich
          danach nicht mehr wählen.
        </p>
      )}
      {defaultValue && (
        <p className="whitespace-pre-wrap">
          Standardwert: {defaultValue.text}{" "}
          {defaultValue.newText === null
            ? "wird entfernt."
            : `wird zu ${written(defaultValue.newText)}.`}
        </p>
      )}
      {formulas.fields.length > 0 && (
        <Listed title="Formeln und Werte aus Verknüpfung, die danach nicht verfügbar sind">
          {formulas.fields.map(({ id, name, tableName, baseName }) => (
            <li key={id}>
              {name} (Tabelle {tableName}, Base {baseName})
            </li>
          ))}
        </Listed>
      )}
      {formulas.hidden > 0 && (
        <p>
          Formeln oder Werte aus Verknüpfung, die du nicht siehst und die danach
          nicht verfügbar sind: {formulas.hidden}
        </p>
      )}
      {views.items.length > 0 && (
        <Listed title="Ansichten, die danach etwas weglassen">
          {views.items.map(({ id, name, table, omits }) => (
            <li key={id}>
              {name} (Tabelle {table}): {omits.join(", ")}
            </li>
          ))}
        </Listed>
      )}
      {views.hidden > 0 && (
        <p>
          Persönliche Ansichten anderer, die danach etwas weglassen:{" "}
          {views.hidden}
        </p>
      )}
    </>
  );
}
