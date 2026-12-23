import { listGroupCandidates, listPlaceGroups } from "@/lib/groups";
import type { Actor } from "@/lib/auth/actor";
import type { ContentPlaceKind } from "@/lib/permissions";
import {
  AddPlaceGroupForms,
  PlaceGroupRoleForm,
  RemovePlaceGroupForm,
} from "./place-group-forms";

/** The groups with a role in a place, and for its managers the forms to change that. */
export async function PlaceGroups({
  kind,
  actor,
  placeId,
}: {
  kind: ContentPlaceKind;
  actor: Actor;
  placeId: string;
}) {
  const result = await listPlaceGroups(kind, actor, placeId);
  if (result.status !== "ok") return null;
  const { groups, roles, canManage } = result;
  const candidates = canManage
    ? await listGroupCandidates(kind, actor, placeId)
    : null;
  const place = { [`${kind}Id`]: placeId };

  return (
    <>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Gruppen</h2>
        {groups.length === 0 ? (
          <p className="text-muted text-sm">Keine.</p>
        ) : (
          <ul className="divide-line border-line rounded-box divide-y border">
            {groups.map((group) => (
              <li key={group.id} className="flex flex-col gap-2 p-3 text-sm">
                <span className="wrap-anywhere">
                  {group.name}
                  <span className="text-muted">
                    {" "}
                    (
                    {group.memberCount === 1
                      ? "1 Mitglied"
                      : `${group.memberCount} Mitglieder`}
                    )
                  </span>
                </span>
                {group.responsible && (
                  <span className="font-semibold">
                    Verantwortlich: Die Leitung dieser Gruppe verwaltet mit
                  </span>
                )}
                {canManage ? (
                  <>
                    <PlaceGroupRoleForm
                      place={place}
                      group={group}
                      // A role stronger than what the actor may give is still shown.
                      roles={
                        roles.some(({ id }) => id === group.roleId)
                          ? roles
                          : [
                              ...roles,
                              { id: group.roleId, name: group.roleName },
                            ]
                      }
                    />
                    <RemovePlaceGroupForm place={place} group={group} />
                  </>
                ) : (
                  <span className="text-muted">{group.roleName}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {candidates && (
        <section className="flex flex-col gap-4">
          <h2 className="text-base font-semibold">Gruppe hinzufügen</h2>
          <AddPlaceGroupForms
            place={place}
            roleLabel="Rolle der Gruppe"
            candidates={candidates}
          />
        </section>
      )}
    </>
  );
}
