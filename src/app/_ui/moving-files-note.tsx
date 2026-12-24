import { Check } from "./choice";
import type { ShownFiles } from "./moving-files";

const countOf = (files: number) =>
  files === 1 ? "1 Datei" : `${files} Dateien`;

/** What becomes of the files when pages go to another place, and whether those that stay are copied. */
export function MovingFiles({
  files: { moving, left, leftHidden, copyable, isTooMuchToCopy },
  copyLeft,
  onCopyLeft,
}: {
  files: ShownFiles;
  copyLeft: boolean;
  onCopyLeft: (copyLeft: boolean) => void;
}) {
  const staying = left.length + leftHidden;
  return (
    <>
      {moving > 0 && (
        <p>
          {countOf(moving)} {moving === 1 ? "zieht" : "ziehen"} mit.
        </p>
      )}
      {staying > 0 && (
        <>
          <p>
            {staying === 1
              ? "1 Datei bleibt am bisherigen Ort, weil sie auch anderswo verwendet wird. Wer nur den neuen Ort sieht, sieht sie nicht."
              : `${staying} Dateien bleiben am bisherigen Ort, weil sie auch anderswo verwendet werden. Wer nur den neuen Ort sieht, sieht sie nicht.`}
          </p>
          {left.length > 0 && (
            <ul
              aria-label="Bleiben am bisherigen Ort"
              // Can be scrolled with the keyboard.
              tabIndex={0}
              className="max-h-40 list-disc overflow-y-auto pl-5 wrap-anywhere"
            >
              {left.map(({ id, name }) => (
                <li key={id}>{name}</li>
              ))}
            </ul>
          )}
          {isTooMuchToCopy ? (
            <p>Zum Kopieren sind es zu viele oder zu große Dateien.</p>
          ) : (
            copyable > 0 && (
              <Check
                checked={copyLeft}
                onChange={(event) => onCopyLeft(event.target.checked)}
              >
                {copyable === staying
                  ? staying === 1
                    ? "Für den neuen Ort kopieren"
                    : "Alle für den neuen Ort kopieren"
                  : `${copyable} von ${staying} für den neuen Ort kopieren`}
              </Check>
            )
          )}
        </>
      )}
    </>
  );
}
