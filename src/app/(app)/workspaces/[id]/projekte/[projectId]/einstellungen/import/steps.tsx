const STEPS = ["Datei", "Zuordnung", "Vorschau", "Ergebnis"] as const;
export type Step = (typeof STEPS)[number];

/** Where in the import a page is. */
export function Steps({ current }: { current: Step }) {
  return (
    <ol
      aria-label="Schritte"
      className="flex flex-wrap gap-x-4 gap-y-1 text-sm"
    >
      {STEPS.map((step, index) => (
        <li
          key={step}
          aria-current={step === current ? "step" : undefined}
          className={
            step === current ? "font-semibold underline" : "text-muted"
          }
        >
          {index + 1}. {step}
        </li>
      ))}
    </ol>
  );
}
