import { useId, useState, type FormEvent } from "react";
import {
  PUBLIC_APP_LIMIT_BOUNDS,
  type PublicAppLimits,
} from "@/lib/apps/public-limits";
import { Button } from "../button";
import { Field } from "../form";
import { SHARE_DETAIL } from "../share-parts";

const FIELDS = [
  {
    name: "dailyEntries",
    label: "Höchstens neue Einträge pro Tag",
    hint: "Auch Regeln, die ein neuer Eintrag auslöst, zählen mit.",
  },
  {
    name: "addressEntries",
    label: "Höchstens neue Einträge je Internetadresse in zehn Minuten",
    hint: "In einem WLAN haben alle dieselbe Internetadresse. Setze die Zahl hoch, wenn dort viele Personen gleichzeitig etwas eintragen.",
  },
] as const;
type Name = keyof PublicAppLimits;

const counted = (count: number) => count.toLocaleString("de-DE");
function problemOf(name: Name, text: string): string | null {
  const { min, max } = PUBLIC_APP_LIMIT_BOUNDS[name];
  const value = Number(text);
  return text !== "" && Number.isInteger(value) && value >= min && value <= max
    ? null
    : `Gib eine ganze Zahl von ${counted(min)} bis ${counted(max)} ein.`;
}

/** How much a public app takes without an account, and how much it took today. */
export function PublicLimits({
  limits,
  busy,
  onChange,
}: {
  limits: PublicAppLimits & { entriesToday: number };
  busy: boolean;
  onChange: (limits: PublicAppLimits) => void;
}) {
  const id = useId();
  const [problems, setProblems] = useState<Partial<Record<Name, string>>>({});

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const entered = new FormData(form);
    const textOf = (name: Name) => String(entered.get(name)).trim();
    const found = FIELDS.flatMap(({ name }) => {
      const problem = problemOf(name, textOf(name));
      return problem ? [[name, problem] as const] : [];
    });
    setProblems(Object.fromEntries(found));
    const [first] = found;
    if (first) {
      form.querySelector<HTMLInputElement>(`[name=${first[0]}]`)!.focus();
      return;
    }
    onChange({
      dailyEntries: Number(textOf("dailyEntries")),
      addressEntries: Number(textOf("addressEntries")),
    });
  }
  const { entriesToday, dailyEntries } = limits;
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 text-sm"
    >
      <h3 id={`${id}-title`} className="font-semibold">
        Grenzen ohne Konto
      </h3>
      <p>
        {`Heute: ${counted(entriesToday)} von ${counted(dailyEntries)}.`}
        {entriesToday >= dailyEntries &&
          " Bis morgen nehmen die Formulare nichts mehr an."}
      </p>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        {FIELDS.map(({ name, label, hint }) => {
          const problem = problems[name];
          return (
            <div key={name} className="flex flex-col gap-1">
              <Field
                // What is stored now, also after somebody else changed it.
                key={limits[name]}
                {...{ name, label, ...PUBLIC_APP_LIMIT_BOUNDS[name] }}
                type="number"
                inputMode="numeric"
                defaultValue={limits[name]}
                aria-invalid={problem ? true : undefined}
                aria-describedby={`${problem ? `${id}-${name}-problem ` : ""}${id}-${name}-hint`}
              />
              {problem && (
                <p
                  id={`${id}-${name}-problem`}
                  role="alert"
                  className="text-negative"
                >
                  {problem}
                </p>
              )}
              <p id={`${id}-${name}-hint`} className={SHARE_DETAIL}>
                {hint}
              </p>
            </div>
          );
        })}
        <Button type="submit" aria-busy={busy} className="self-start">
          Grenzen speichern
        </Button>
      </form>
      <p className={SHARE_DETAIL}>
        Schutz vor Bots und Spam ist immer eingeschaltet. Er läuft unsichtbar
        und ohne fremden Dienst.
      </p>
    </section>
  );
}
