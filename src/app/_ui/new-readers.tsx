/** Who gets access to something that changes its place, before that is confirmed. */
export function NewReaders({
  readers,
}: {
  readers: {
    id: string;
    name: string;
    roleName: string;
    /** Guest of the workspace. */
    external: boolean;
  }[];
}) {
  if (readers.length === 0) return <p>Niemand bekommt dadurch neu Zugriff.</p>;
  return (
    <>
      <p>Diese Personen bekommen dadurch Zugriff:</p>
      <ul
        aria-label="Bekommen Zugriff"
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
