import type { NewPlaceGroups } from "@/lib/groups";

/** A group as an option that names who gets access. */
export const groupCircle = ({
  name,
  memberCount,
  externalCount,
}: NewPlaceGroups["groups"][number]) =>
  `${name}: ${memberCount === 1 ? "1 Mitglied" : `${memberCount} Mitglieder`}, davon ${externalCount === 0 ? "keine" : externalCount} extern`;
