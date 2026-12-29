"use client";

import { useState } from "react";
import { Select } from "@/app/_ui/choice";
import { DateField } from "@/app/_ui/date-field";
import { Notice } from "@/app/_ui/form";
import { TOKEN_PERIODS, type TokenPeriod } from "@/lib/tokens/expiry";

const PERIODS: Record<TokenPeriod, string> = {
  "7d": "7 Tage",
  "30d": "30 Tage",
  "90d": "90 Tage",
  "6m": "6 Monate",
  "12m": "12 Monate",
};

/** The end a token has now, its day in the time zone of the account. Null for none. */
export type TokenEnd = { date: string; isOver: boolean } | null;

const keptText = (end: TokenEnd) =>
  !end
    ? "Bleibt unbegrenzt"
    : end.isOver
      ? `Bleibt abgelaufen (${end.date})`
      : `Bleibt bis ${end.date}`;

/** What a form says at this field. */
export const expiryError = (
  refusal: { message: string; invalid?: string[] } | null,
) => (refusal?.invalid?.includes("expiry") ? refusal.message : null);

/** How long a token works. Sends "expiry", and "until" for an own date. */
export function ExpiryField({
  value,
  until,
  today,
  end,
  error,
}: {
  value: string;
  until: string | undefined;
  /** In the time zone of the account. */
  today: string;
  /** Of a token that exists, which may keep it. */
  end?: TokenEnd;
  error: string | null;
}) {
  const [choice, setChoice] = useState(value);
  const options = [
    ...(end === undefined ? [] : [{ id: "keep", name: keptText(end) }]),
    ...TOKEN_PERIODS.map((id) => ({ id, name: PERIODS[id] })),
    { id: "date", name: "Eigenes Datum" },
    { id: "never", name: "Unbegrenzt" },
  ];
  const described = {
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? "token-expiry-error" : undefined,
  };
  return (
    <div className="flex flex-col gap-2">
      <Select
        label="Gültig"
        name="expiry"
        options={options}
        defaultValue={value}
        onChange={(event) => setChoice(event.target.value)}
        {...described}
      />
      {/* Not only hidden: a day that is refused would keep the form from being sent. */}
      {choice === "date" && (
        <DateField
          label="Gültig bis"
          name="until"
          min={today}
          defaultValue={until}
          required
          {...described}
        />
      )}
      {choice === "never" && (
        <p className="text-muted text-sm">Das Token gilt bis zum Widerruf.</p>
      )}
      {error && (
        <div id="token-expiry-error">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
    </div>
  );
}
