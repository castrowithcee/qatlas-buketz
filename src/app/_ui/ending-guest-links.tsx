/** Before a board or its place goes away: the links for guests end for good. */
export function EndingGuestLinks({
  count,
}: {
  /** Null: there may be some, which only those know who manage the place. */
  count: number | null;
}) {
  if (count === 0) return null;
  return (
    <p className="bg-notice-soft rounded-control p-2">
      {count === null
        ? "Gibt es Links für Gäste zu diesem Board, enden sie dadurch."
        : count === 1
          ? "1 Link für Gäste endet dadurch sofort und kommt nicht zurück."
          : `${count} Links für Gäste enden dadurch sofort und kommen nicht zurück.`}
    </p>
  );
}
