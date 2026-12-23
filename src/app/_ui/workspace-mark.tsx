/** The first letter of a name in a small tile; the name stands beside it. */
export function Mark({
  name,
  round = false,
}: {
  name: string;
  round?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={`flex size-6 shrink-0 items-center justify-center text-xs font-bold uppercase ${round ? "bg-accent-soft text-fg rounded-full" : "bg-accent text-accent-fg rounded-control"}`}
    >
      {[...name.trim()][0]}
    </span>
  );
}
