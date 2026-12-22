/** Whether the database refused a change because a project would lose its last manager. */
export function isLastManagerError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("the last manager of a place stays")
  );
}
