"use client";

import { createContext, useContext, useId, useState } from "react";
import type { ReactNode } from "react";
import { MAX_PHONE_BAR } from "@/lib/accounts/phone-bar-rules";
import { Button } from "./button";
import { SwitchMark } from "./choice";
import { Icon } from "./icons";
import { barChoice, barNames, navEntries, shortTitle } from "./nav-entries";
import { Sheet } from "./sheet";

const PhoneBarContext = createContext<{
  chosen: readonly string[];
  choose: (next: string[]) => void;
}>({ chosen: [], choose() {} });

/** The kept names of the areas in the bar of a phone, and a new choice of them. */
export const usePhoneBar = () => useContext(PhoneBarContext);

export function PhoneBarProvider({
  initial,
  save,
  children,
}: {
  initial: readonly string[];
  /** Keeps the choice for the account. */
  save: (next: string[]) => Promise<unknown>;
  children: ReactNode;
}) {
  /** Goes before what the server says, whose answer may be older. */
  const [chosen, setChosen] = useState<string[] | null>(null);
  return (
    <PhoneBarContext
      value={{
        chosen: chosen ?? initial,
        choose(next) {
          setChosen(next);
          // Without an answer the choice holds at least until the next load.
          save(next).catch(() => {});
        },
      }}
    >
      {children}
    </PhoneBarContext>
  );
}

const EXPLAINED = `Bis zu ${MAX_PHONE_BAR} Bereiche, in deiner Reihenfolge. Alles andere steht unter „Mehr“.`;
const LAST = "Mindestens ein Bereich bleibt in der Leiste.";
const FULL = `Es passen ${MAX_PHONE_BAR} Bereiche in die Leiste. Nimm zuerst einen heraus.`;

/** Every area there is, those of the bar first and in their order. */
function PhoneBarList() {
  const { chosen, choose } = usePhoneBar();
  const inBar = barChoice(chosen);
  const [said, setSaid] = useState("");
  const reason = useId();
  const isLast = inBar.length === 1;
  const isFull = inBar.length >= MAX_PHONE_BAR;
  // Of any workspace: the choice holds for all of them, and one without an area leaves it out.
  const entries = navEntries("any", true);
  const names = [
    ...inBar,
    ...barNames().filter((name) => !inBar.includes(name)),
  ];

  function move(name: string, label: string, by: -1 | 1) {
    const at = inBar.indexOf(name) + by;
    if (at < 0 || at >= inBar.length) return;
    const next = inBar.filter((one) => one !== name);
    next.splice(at, 0, name);
    choose(next);
    setSaid(`${label} steht an Stelle ${at + 1} von ${inBar.length}.`);
  }

  function toggle(name: string, label: string) {
    const on = inBar.includes(name);
    if (on ? isLast : isFull) {
      setSaid(on ? LAST : FULL);
      return;
    }
    choose(on ? inBar.filter((one) => one !== name) : [...inBar, name]);
    setSaid(`${label} ist ${on ? "nicht mehr" : "jetzt"} in der Leiste.`);
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted text-sm">{EXPLAINED}</p>
      <ul className="flex flex-col gap-0.5">
        {names.map((name) => {
          const entry = entries.find((one) => one.barName === name)!;
          const label = shortTitle(entry);
          const at = inBar.indexOf(name);
          const on = at >= 0;
          const isFixed = on ? isLast : isFull;
          return (
            <li
              key={name}
              className={`rounded-control flex min-h-11 items-center gap-1 pr-1 pl-2.5 ${on ? "bg-raise" : ""}`}
            >
              <Icon name={entry.icon} />
              <span className="min-w-0 flex-1 pl-1.5 break-words">{label}</span>
              {on &&
                ([-1, 1] as const).map((by) => (
                  <Button
                    key={by}
                    look="quiet"
                    icon={by < 0 ? "up" : "down"}
                    label={`${label} nach ${by < 0 ? "vorn" : "hinten"}`}
                    className="min-h-11 min-w-11 aria-disabled:opacity-25"
                    // Not disabled, which would take the focus away.
                    aria-disabled={at + by < 0 || at + by >= inBar.length}
                    onClick={() => move(name, label, by)}
                  />
                ))}
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={`${label} in der Leiste`}
                aria-disabled={isFixed || undefined}
                aria-describedby={isFixed ? reason : undefined}
                className="flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center aria-disabled:opacity-60"
                onClick={() => toggle(name, label)}
              >
                <SwitchMark on={on} />
              </button>
            </li>
          );
        })}
      </ul>
      {(isLast || isFull) && (
        <p id={reason} className="text-muted text-sm">
          {isLast ? LAST : FULL}
        </p>
      )}
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}

/** "Leiste anpassen" as a sheet. */
export const PhoneBarSetup = ({ onClose }: { onClose: () => void }) => (
  <Sheet title="Leiste anpassen" onClose={onClose}>
    <PhoneBarList />
  </Sheet>
);

/** The same choice as a setting of the account. */
export const PhoneBarSetting = () => (
  <div className="max-w-md">
    <PhoneBarList />
  </div>
);
