import type { NewReader } from "@/lib/tasks";

/** Who could read a task for the first time after a change. */
export function NewReaders({ readers }: { readers: NewReader[] }) {
  if (readers.length === 0) return <p>Niemand kommt neu dazu.</p>;
  return (
    <>
      <p>Diese Personen können dann neu lesen:</p>
      <ul aria-label="Neu lesen können" className="list-disc pl-5">
        {readers.map((reader) => (
          <li key={reader.id} className="break-words">
            {reader.name} ({reader.roleName})
            {reader.external && <strong> Extern</strong>}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Where a task lies in the team and in a project of a personal area, now or after a change. */
export const TeamDecides = () => (
  <p>
    Solange die Aufgabe in einem Teamprojekt liegt, sehen und bearbeiten sie nur
    Personen mit Zugang zu einem ihrer Teamprojekte, auch in deinem eigenen
    Projekt. Felder, die nur eigene Projekte verwenden, sind so lange
    ausgeblendet.
  </p>
);

/** Who could read pages before a move and cannot afterwards. */
export function LosingReaders({
  readers,
}: {
  readers: Pick<NewReader, "id" | "name" | "roleName" | "external">[];
}) {
  if (readers.length === 0) return <p>Niemand verliert dadurch den Zugriff.</p>;
  return (
    <>
      <p>Diese Personen verlieren dadurch den Zugriff:</p>
      <ul
        aria-label="Verlieren Zugriff"
        className="list-disc pl-5 wrap-anywhere"
      >
        {readers.map((reader) => (
          <li key={reader.id}>
            {reader.name} ({reader.roleName})
            {reader.external && <strong> Extern</strong>}
          </li>
        ))}
      </ul>
    </>
  );
}

type Reader = Pick<NewReader, "id" | "name" | "roleName" | "external">;

export function ReaderList({
  intro,
  label,
  readers,
}: {
  intro: string;
  label: string;
  readers: Reader[];
}) {
  return (
    <>
      <p>{intro}</p>
      <ul aria-label={label} className="list-disc pl-5 wrap-anywhere">
        {readers.map((reader) => (
          <li key={reader.id}>
            {reader.name} ({reader.roleName})
            {reader.external && <strong> Extern</strong>}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Who sees the history and earlier versions of what goes to another place for the first time. */
export function HistoryReaders({ readers }: { readers: Reader[] }) {
  if (readers.length === 0) {
    return (
      <p>
        Frühere Versionen und Verlauf ziehen mit. Niemand sieht sie dadurch
        erstmals.
      </p>
    );
  }
  return (
    <ReaderList
      intro="Frühere Versionen und Verlauf ziehen mit. Diese Personen sehen sie dadurch erstmals:"
      label="Sehen frühere Versionen erstmals"
      readers={readers}
    />
  );
}
