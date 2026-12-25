import type { Actor } from "@/lib/auth/actor";
import { personalPath, workspacePersonalPath } from "@/lib/auth/routes";
import { getPersonal } from "@/lib/personal";
import { loadAreaRules } from "./inspection/area-rules-data";
import type { PersonalPlace } from "./personal-head";
import { personalOwner } from "./personal-text";

type Owned = { id: string; owner: { id: string; name: string } | null };

/** What the head of a project or base in a personal area says about it. `listed`: those that the actor sees. */
export async function loadPersonalPlace(
  actor: Actor,
  workspaceId: string,
  { id, areaId }: { id: string; areaId: string },
  listed: { own: Owned[]; shared: Owned[] } | null,
): Promise<PersonalPlace> {
  const found = [...(listed?.own ?? []), ...(listed?.shared ?? [])].find(
    (one) => one.id === id.toLowerCase(),
  );
  const { own, ownerName } = personalOwner(found ?? { owner: null }, actor);
  const [area, rules] = await Promise.all([
    getPersonal(actor, areaId),
    loadAreaRules(actor, workspaceId, own ? null : ownerName),
  ]);
  return {
    own,
    ownerName,
    // Whoever is invited into the place alone does not see the area.
    href: area
      ? personalPath(workspaceId, areaId)
      : workspacePersonalPath(workspaceId),
    rules,
  };
}
