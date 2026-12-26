import { useState } from "react";
import type { AppEditorOptions } from "@/lib/apps";
import { MAX_GRANTS } from "@/lib/apps/format";
import { Button } from "../button";
import { Check } from "../choice";

type Grant = AppEditorOptions["grants"][number];

const grantName = ({ holder }: Grant) =>
  holder.kind === "invitation"
    ? `${holder.email} (eingeladen)`
    : holder.kind === "group"
      ? `Gruppe ${holder.name}`
      : holder.name;

/**
 * Who sees a page or block. Without a value everybody with access, with a list those in it and those who manage the
 * base, so an empty list leaves only the latter.
 */
export function VisibleTo({
  value,
  grants,
  onChange,
}: {
  value: string[] | undefined;
  grants: Grant[];
  onChange: (value: string[] | undefined) => void;
}) {
  /** Chosen ones are wanted although none is chosen yet. */
  const [isPicking, setPicking] = useState(false);
  const mode =
    value === undefined
      ? "all"
      : value.length > 0 || isPicking
        ? "some"
        : "managers";
  const gone = (value ?? []).filter((id) => !grants.some((g) => g.id === id));
  const choose = (next: typeof mode) => {
    setPicking(next === "some");
    if (next === "all") onChange(undefined);
    // With "some" nobody but the managers until somebody is chosen.
    else if (next === "managers" || value === undefined) onChange([]);
  };
  const put = (next: string[]) => {
    setPicking(true);
    onChange(next);
  };
  return (
    <fieldset className="flex min-w-0 flex-col text-sm">
      <legend className="mb-1">Sichtbar für</legend>
      {(
        [
          ["all", "Alle mit Zugang zur App"],
          ["some", "Ausgewählte Zugänge"],
          ["managers", "Nur Verwalter der Base"],
        ] as const
      ).map(([id, label]) => (
        <label key={id} className="min-h-target flex items-center gap-3">
          <input
            type="radio"
            className="accent-accent size-5 min-h-0 min-w-0 shrink-0"
            checked={mode === id}
            onChange={() => choose(id)}
          />
          <span className="min-w-0 break-words">{label}</span>
        </label>
      ))}
      {mode === "some" && (
        <div role="group" aria-label="Zugänge" className="pl-4">
          {grants.length === 0 && (
            <p className="text-muted text-xs">
              Die App hat noch keine Zugänge.
            </p>
          )}
          {grants.map((grant) => {
            const isOn = value!.includes(grant.id);
            return (
              <Check
                key={grant.id}
                checked={isOn}
                disabled={!isOn && value!.length >= MAX_GRANTS}
                onChange={() =>
                  put(
                    isOn
                      ? value!.filter((id) => id !== grant.id)
                      : [...value!, grant.id],
                  )
                }
              >
                {grantName(grant)}
              </Check>
            );
          })}
          {gone.map((id) => (
            <div key={id} className="flex items-center justify-between gap-2">
              <span className="text-muted">Zugang gelöscht</span>
              <Button
                look="quiet"
                icon="close"
                label="Gelöschten Zugang entfernen"
                onClick={() => put(value!.filter((one) => one !== id))}
              />
            </div>
          ))}
          <p className="text-muted text-xs">
            {value!.length === 0
              ? "Noch niemand ausgewählt: Bis dahin sehen es nur die Verwalter der Base."
              : "Außer den Ausgewählten sehen es die Verwalter der Base."}
          </p>
        </div>
      )}
    </fieldset>
  );
}
