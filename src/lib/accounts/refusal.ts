/** What an account is the last active holder of, so that it can be neither locked nor deleted. */
export type LastHolder = {
  instanceAdmin: boolean;
  /** Where nobody else is an owner, or without an owner nobody else manages the members. */
  workspaces: { id: string; name: string; lastOwner: boolean }[];
  /** How many places per workspace nobody else manages. Their names stay with their members. */
  places: { id: string; name: string; places: number }[];
};

/** One sentence per reason with the step that removes it. */
export function describeLastHolder(holder: LastHolder): string[] {
  return [
    ...(holder.instanceAdmin
      ? [
          "Das Konto ist der letzte aktive Instanz-Admin. Entsperre zuerst einen anderen oder richte einen weiteren ein.",
        ]
      : []),
    ...holder.workspaces.map(({ name, lastOwner }) =>
      lastOwner
        ? `Im Workspace „${name}“ ist das Konto der letzte aktive Owner. Dort muss zuerst ein anderes Mitglied Owner werden.`
        : `Im Workspace „${name}“ verwaltet sonst kein aktives Konto die Mitglieder. Dort muss zuerst ein anderes Mitglied Admin werden.`,
    ),
    ...holder.places.map(
      ({ name, places }) =>
        `Im Workspace „${name}“ ist das Konto der letzte aktive Verwalter von ${places === 1 ? "einem Projekt, einem Teamspace oder einer Base" : `${places} Projekten, Teamspaces oder Bases`}. Dort muss zuerst ein anderes Mitglied Verwalter werden.`,
    ),
  ];
}
