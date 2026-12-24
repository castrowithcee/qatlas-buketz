"use client";

import { useId } from "react";
import type { NumberFormat } from "@/lib/bases/fields";
import type { FormulaType } from "@/lib/formulas";
import { Button } from "../button";
import { Chip } from "../chip";
import { controlClass, Segmented } from "../choice";
import { Icon } from "../icons";
import { Announce } from "./announce";
import { typeLabel, type Outcome } from "./result";

const FORMATS: { id: NumberFormat["kind"]; label: string }[] = [
  { id: "plain", label: "Zahl" },
  { id: "currency", label: "Betrag" },
  { id: "percent", label: "Prozent" },
];

const MESSAGES: Record<Exclude<Outcome["status"], "value">, string> = {
  none: "Noch kein Ergebnis",
  "no-entry": "Sobald es einen Eintrag gibt, steht hier ein Ergebnis.",
  loading: "Werte werden geladen …",
  failed: "Die Werte dieses Eintrags wurden nicht geladen.",
  hidden: "Keine Berechtigung",
  error: "Kein Ergebnis für diesen Eintrag",
};

/** What the formula results in for one entry, and how a number is shown. */
export function ResultView({
  entries,
  entryId,
  onEntry,
  outcome,
  type,
  format,
  onFormat,
  onRetry,
}: {
  entries: { id: string; name: string }[];
  entryId: string | null;
  onEntry: (id: string) => void;
  outcome: Outcome;
  /** Null without a formula, and when it depends on something hidden. */
  type: FormulaType | null;
  /** The shown one, null when the result is no number. */
  format: NumberFormat["kind"] | null;
  onFormat: (kind: NumberFormat["kind"]) => void;
  onRetry: () => void;
}) {
  const id = useId();
  const { status } = outcome;
  const text = status === "value" ? outcome.text : MESSAGES[status];
  return (
    <div className="bg-raise rounded-box grid gap-3 px-4 py-3.5 text-sm">
      <label className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="text-muted">Ergebnis für</span>
        <select
          className={`${controlClass} w-auto flex-1 basis-32`}
          value={entryId ?? ""}
          onChange={(event) => onEntry(event.target.value)}
        >
          {entries.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
          {entries.length === 0 && <option value="">Noch kein Eintrag</option>}
        </select>
      </label>
      <div className="flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1">
        {status === "value" && text !== "" ? (
          // Not read at each character, see below.
          <output
            aria-live="off"
            className="max-h-40 min-w-0 overflow-y-auto text-[1.1875rem] leading-[1.4] font-[650] wrap-anywhere whitespace-pre-wrap"
          >
            {text}
          </output>
        ) : (
          <p className="text-muted flex min-w-0 items-center gap-2 wrap-anywhere">
            {status === "hidden" && <Icon name="lock" />}
            {text || "Leer"}
          </p>
        )}
        {status === "failed" && (
          <Button onClick={onRetry}>Erneut versuchen</Button>
        )}
        {type && <Chip tone="accent">{typeLabel(type)}</Chip>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <span aria-hidden="true" className="text-muted">
          Format
        </span>
        <Segmented
          compact
          label="Format"
          name={`${id}-format`}
          options={FORMATS}
          value={format}
          onChange={onFormat}
          disabled={format === null}
        />
      </div>
      <Announce text={status === "none" ? "" : `Ergebnis: ${text || "Leer"}`} />
    </div>
  );
}
