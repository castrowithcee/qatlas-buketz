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
