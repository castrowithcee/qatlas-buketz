import type { TeamPlaceKind } from "@/lib/permissions";
import { Button, buttonClass } from "./button";
import { Select } from "./choice";
import { Notice } from "./form";
import { Icon } from "./icons";
import { flatList } from "./property";

const DELIMITERS = [
  { id: ";", name: "Semikolon" },
  { id: ",", name: "Komma" },
  { id: "\t", name: "Tabulator" },
];
const row =
  "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm";

function Kind({ name, holds }: { name: string; holds: string }) {
  return (
    <span className="flex min-w-0 flex-1 basis-60 flex-col">
      <span className="font-semibold">{name}</span>
      <span className="text-muted text-[0.8125rem]">{holds}</span>
    </span>
  );
}

function PageExports({
  base,
  isProject,
}: {
  base: string;
  isProject: boolean;
}) {
  return (
    <>
      <li className={row}>
        <Kind
          name={isProject ? "Dokumentation" : "Seiten"}
          holds="Je Seite eine Markdown-Datei, zusammen als ZIP"
        />
        <a href={`${base}/pages`} download className={buttonClass()}>
          <Icon name="download" />
          {isProject ? "Dokumentation" : "Seiten"} als Markdown (ZIP)
        </a>
      </li>
      {!isProject && (
        <li className={row}>
          <Kind
            name="Seitenarchiv"
            holds="Alle Seiten mit ihren Dateien, verlustfrei wieder importierbar"
          />
          <a href={`${base}/archive`} download className={buttonClass()}>
            <Icon name="download" />
            Seiten als Archiv (ZIP)
          </a>
        </li>
      )}
    </>
  );
}

/** The downloads of a place: plain links to the API, which takes the session cookie. */
export function PlaceExport({
  place,
  isTooLarge = false,
}: {
  place: { kind: TeamPlaceKind; id: string };
  /** The export of a base is larger than what an import takes. */
  isTooLarge?: boolean;
}) {
  const base = `/api/v1/${place.kind}s/${place.id}/export`;
  const isProject = place.kind === "project";
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-[0.9375rem] font-semibold">Export</h2>
      <p className="text-muted text-sm">
        Enthält nur, was du selbst lesen darfst.
        {place.kind === "base" &&
          " Von verborgenen Zielen steht darin nur die Anzahl. Papierkorb, Verlauf und Zugriffe der Base sind nicht enthalten."}
      </p>
      {isTooLarge && (
        <Notice>
          Diese Base ist so groß, dass sich ihr Archiv nicht wieder importieren
          lässt. Der Export enthält trotzdem alles, was du lesen darfst.
        </Notice>
      )}
      <ul className={flatList}>
        {isProject && (
          <li>
            <form action={`${base}/tasks`} method="get" className={row}>
              <Kind
                name="Aufgaben"
                holds="Als CSV für eine Tabellenkalkulation, wieder einlesbar"
              />
              <span className="flex flex-wrap items-end gap-2">
                <Select
                  label="Trennzeichen"
                  name="delimiter"
                  defaultValue=";"
                  options={DELIMITERS}
                />
                <Button type="submit" icon="download">
                  Aufgaben als CSV
                </Button>
              </span>
            </form>
          </li>
        )}
        {place.kind === "base" ? (
          <li className={row}>
            <Kind
              name="Alles"
              holds="Tabellen mit Feldern, Einträgen, Kommentaren und Ansichten, Regeln, Apps und Dateien als ZIP, dazu je Tabelle eine CSV"
            />
            <a href={`${base}/archive`} download className={buttonClass()}>
              <Icon name="download" />
              Base als Archiv (ZIP)
            </a>
          </li>
        ) : (
          <PageExports base={base} isProject={isProject} />
        )}
      </ul>
    </section>
  );
}
