"use client";

import { useState } from "react";
import type {
  BaseHistoryChange,
  BaseHistoryFieldChange,
  BaseHistoryList,
  BaseHistoryValue,
} from "@/lib/bases";
import { BASE_FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { wholeChangeAction } from "./actions";
import { amount, fieldName, valueText } from "./text";

/** What one operation did to one entry, field by field. */
export function ChangeFields({
  baseId,
  change: cut,
}: {
  baseId: string;
  change: BaseHistoryChange;
}) {
  const [whole, setWhole] = useState<BaseHistoryChange | null>(null);
  const [failed, setFailed] = useState(false);
  const change = whole ?? cut;
  if (change.changes.length === 0) return null;
  const isCut =
    !whole &&
    change.changes.some(
      (one) =>
        ("before" in one &&
          (one.before?.cutFrom != null || one.after?.cutFrom != null)) ||
        ("added" in one && (one.added.more > 0 || one.removed.more > 0)),
    );
  async function showWhole() {
    setFailed(false);
    const found = await wholeChangeAction(
      baseId,
      cut.operationId,
      cut.entry.id,
    ).catch(() => null);
    if (found) setWhole(found);
    else setFailed(true);
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <dl className="flex flex-col gap-1 self-stretch">
        {change.changes.map((one) => (
          <div key={one.field.id} className="flex flex-col">
            <dt className="text-muted">{fieldName(one.field)}</dt>
            <dd className="wrap-anywhere">
              <Values change={one} kind={change.kind} />
            </dd>
          </div>
        ))}
      </dl>
      {isCut && (
        <button
          type="button"
          onClick={() => void showWhole()}
          className="min-h-target min-w-target underline"
        >
          Ganzen Text zeigen
        </button>
      )}
      {failed && <p role="alert">Das Laden ist fehlgeschlagen.</p>}
    </div>
  );
}

function Values({
  change,
  kind,
}: {
  change: BaseHistoryFieldChange;
  kind: BaseHistoryChange["kind"];
}) {
  if ("added" in change) {
    return (
      <>
        <Links label="Hinzugekommen" list={change.added} />
        <Links label="Entfernt" list={change.removed} />
      </>
    );
  }
  const { before, after, field } = change;
  if ((kind === "created" || kind === "discarded") && !before) {
    return <Value value={after} type={field.type} />;
  }
  return (
    <span className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-muted min-w-0 whitespace-pre-wrap">
        <span className="sr-only">vorher </span>
        <Value value={before} type={field.type} />
      </span>
      <span aria-hidden="true">→</span>
      <span className="min-w-0 whitespace-pre-wrap">
        <span className="sr-only">nachher </span>
        <Value value={after} type={field.type} />
      </span>
    </span>
  );
}

function Value({
  value,
  type,
}: {
  value: BaseHistoryValue | null;
  /** The present type of the field. */
  type: BaseHistoryFieldChange["field"]["type"];
}) {
  if (!value) return <span className="text-muted">leer</span>;
  return (
    <>
      {valueText(value)}
      {type && value.type !== type && (
        <span className="text-muted">
          {" "}
          (als {BASE_FIELD_TYPE_LABELS[value.type]})
        </span>
      )}
    </>
  );
}

function Links({ label, list }: { label: string; list: BaseHistoryList }) {
  const names = list.items.map(
    ({ name, deleted }) =>
      `${name ?? "Ohne Namen"}${deleted ? " (im Papierkorb)" : ""}`,
  );
  if (list.more > 0) names.push(`${amount(list.more)} weitere`);
  if (list.hidden > 0)
    names.push(`Keine Berechtigung (${amount(list.hidden)})`);
  if (list.unavailable > 0) {
    names.push(`Gelöscht (${amount(list.unavailable)})`);
  }
  if (names.length === 0) return null;
  return (
    <span className="block">
      {label}: {names.join(", ")}
    </span>
  );
}
