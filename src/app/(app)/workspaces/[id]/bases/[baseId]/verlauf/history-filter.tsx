"use client";

import { useRouter } from "next/navigation";
import { useRef } from "react";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { DatePeriod } from "@/app/_ui/date-field";
import { NoScriptSubmit } from "@/app/_ui/form";
import { FILTER_KEYS, type AskedFilter, type FilterKey } from "./filter";

type Choice = { id: string; name: string };

/** Each choice replaces the address at once. Without JavaScript the button sends the form. */
export function HistoryFilterForm({
  path,
  asked,
  tables,
  people,
  agents,
}: {
  path: string;
  asked: AskedFilter;
  tables: Choice[];
  people: Choice[];
  agents: Choice[];
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  function apply() {
    const data = new FormData(form.current!);
    const query = new URLSearchParams(
      FILTER_KEYS.flatMap((key) => {
        const value = String(data.get(key) ?? "");
        return value ? [[key, value]] : [];
      }),
    );
    router.replace(query.size ? `${path}?${query}` : path, { scroll: false });
  }
  const select = (key: FilterKey, label: string, options: Choice[]) => (
    <Select
      label={label}
      name={key}
      empty="Alle"
      options={options}
      defaultValue={asked[key] ?? ""}
    />
  );
  const isSet = Object.keys(asked).length > 0;
  return (
    <form
      ref={form}
      aria-label="Filter"
      action={path}
      onChange={apply}
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] items-end gap-3"
    >
      {select("tabelle", "Tabelle", tables)}
      {select("person", "Person", people)}
      {select("agent", "Agent", agents)}
      <DatePeriod
        from={{
          label: "Von",
          name: "von",
          isPast: true,
          defaultValue: asked.von,
        }}
        to={{
          label: "Bis",
          name: "bis",
          isPast: true,
          defaultValue: asked.bis,
        }}
      />
      {isSet && (
        <Button
          look="quiet"
          className="justify-self-start"
          onClick={() => {
            // Also what was typed and is no date.
            form.current!.reset();
            for (const key of FILTER_KEYS) {
              (
                form.current!.elements.namedItem(key) as HTMLInputElement
              ).value = "";
            }
            apply();
          }}
        >
          Filter zurücksetzen
        </Button>
      )}
      <NoScriptSubmit />
    </form>
  );
}
