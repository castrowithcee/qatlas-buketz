import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import type { Problem } from "./write-entries";

export type Report = {
  text: string;
  isError?: boolean;
  notes?: string[];
  /** The values and entries that were left as they are. */
  problems?: Problem[];
};

const MOST = 1000;
const LONGEST = 120;

const cut = (text: string) =>
  text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text;

/** What came of changing many values. It stays until it is closed. */
export function ReportBox({
  report: { text, isError, notes = [], problems = [] },
  onClose,
}: {
  report: Report;
  onClose: () => void;
}) {
  const more = problems.length - MOST;
  return (
    <section
      aria-label="Ergebnis"
      className="border-control rounded-box flex items-start gap-2 border p-2 pl-3"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 py-1 text-sm">
        <Notice tone={isError ? "error" : "info"}>{text}</Notice>
        {notes.map((note) => (
          <p key={note} className="text-muted wrap-anywhere">
            {note}
          </p>
        ))}
        {problems.length > 0 && (
          <ul
            aria-label="Nicht übernommen"
            // Scrolls, so the keys have to reach it.
            tabIndex={0}
            className="flex max-h-48 flex-col gap-1 overflow-y-auto wrap-anywhere"
          >
            {problems.slice(0, MOST).map((problem, at) => (
              <li key={at}>
                <b className="font-semibold">
                  {problem.label}
                  {problem.field && `, ${problem.field}`}:
                </b>{" "}
                {problem.text !== undefined &&
                  (problem.text.trim() === ""
                    ? "leer. "
                    : `„${cut(problem.text)}“. `)}
                <span className="text-muted">{problem.reason}</span>
              </li>
            ))}
            {more > 0 && (
              <li>{`Und ${more.toLocaleString("de-DE")} weitere.`}</li>
            )}
          </ul>
        )}
      </div>
      <Button
        look="quiet"
        icon="close"
        label="Ergebnis schließen"
        onClick={onClose}
      />
    </section>
  );
}
