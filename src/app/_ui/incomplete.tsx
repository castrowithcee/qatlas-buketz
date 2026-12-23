/** Marks a task before its title that lacks a required field, in words. */
export function IncompleteMark() {
  return (
    <span className="border-line text-muted rounded-box mr-1 inline-block border px-1 text-xs font-medium">
      Unvollständig
      <span className="sr-only">: </span>
    </span>
  );
}
