/** Says before pages leave a project which of its fields they keep values of that nobody can set there. */
export function KeptFields({
  fields,
}: {
  fields: { id: string; name: string }[];
}) {
  if (fields.length === 0) return null;
  const names = fields.map(({ name }) => `„${name}“`).join(", ");
  return (
    <p className="wrap-anywhere">
      {fields.length === 1
        ? `Das Feld ${names} gehört zum bisherigen Projekt. Sein Wert bleibt lesbar, lässt sich dort aber nur noch entfernen.`
        : `Die Felder ${names} gehören zum bisherigen Projekt. Ihre Werte bleiben lesbar, lassen sich dort aber nur noch entfernen.`}
    </p>
  );
}
