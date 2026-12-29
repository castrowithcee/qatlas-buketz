import { listAddableAgents } from "@/lib/agents/places";
import type { Actor } from "@/lib/auth/actor";
import { listGroupCandidates, listPlaceGroups } from "@/lib/groups";
import type { TeamPlaceKind } from "@/lib/permissions";
import { listPlaceMembers } from "@/lib/places";
import { AccessList, AddAccess, AddAgent } from "./place-access-list";
import { groupEntry, memberEntry, responsibleText } from "./place-access-text";
import { SelectSetting } from "./setting";

type Place = { kind: TeamPlaceKind; id: string };

async function readAccess(actor: Actor, { kind, id }: Place) {
  // Before reading, so that an answer from after it counts as newer.
  const readAt = Date.now();
  const [people, groups, candidates] = await Promise.all([
    listPlaceMembers(kind, actor, id),
    listPlaceGroups(kind, actor, id),
    listGroupCandidates(kind, actor, id),
  ]);
  return people.status === "ok" && groups.status === "ok"
    ? { people, groups, candidates, readAt }
    : null;
}

/**
 * Who has access to a place: the responsible group, then every group and person with
 * their role. Its managers change it there, everybody else sees it.
 */
export async function PlaceAccess({
  actor,
  place,
  version,
  responsible,
  peopleOnly = false,
}: {
  actor: Actor;
  place: Place;
  version: number;
  responsible: { id: string; name: string } | null;
  /** A project or base in a personal area: no groups, one role per person. */
  peopleOnly?: boolean;
}) {
  const access = await readAccess(actor, place);
  if (!access) return null;
  const { people, groups, candidates, readAt } = access;
  const { canManage } = people;
  const shared = { accountId: actor.accountId, place };
  const addable = canManage
    ? await listAddableAgents(place.kind, actor, place.id)
    : null;
  const leads = people.members
    .filter((member) => member.groups.some((group) => group.leads))
    .map(({ name }) => name);
  return (
    <>
      {!peopleOnly && (
        <section className="flex flex-col gap-2.5">
          <h2 className="text-[0.9375rem] font-semibold">
            Verantwortliche Gruppe
          </h2>
          <p className="text-muted text-sm">
            {!canManage && responsible && (
              <span className="text-fg">{responsible.name}. </span>
            )}
            {responsibleText(responsible, leads)}
          </p>
          {canManage &&
            (groups.groups.length === 0 ? (
              <p className="text-muted text-sm">
                Zur Wahl stehen Gruppen mit Zugriff. Füge dafür unten eine
                hinzu.
              </p>
            ) : (
              <SelectSetting
                {...shared}
                version={version}
                setting="responsibleGroupId"
                label="Verantwortliche Gruppe"
                hideLabel
                value={responsible?.id ?? ""}
                options={groups.groups}
                empty="Keine"
                question={
                  responsible
                    ? {
                        title: "Verantwortliche Gruppe ändern",
                        text: `Die Leitung der Gruppe „${responsible.name}“${leads.length > 0 ? ` (${leads.join(", ")})` : ""} verwaltet hier dann nicht mehr mit. Die Rolle ihrer Mitglieder bleibt.`,
                        confirm: "Ändern",
                      }
                    : undefined
                }
              />
            ))}
        </section>
      )}
      <section className="flex flex-col gap-2.5">
        <h2 className="text-[0.9375rem] font-semibold">Zugriff</h2>
        {!peopleOnly && (
          <p className="text-muted text-sm">
            Gilt für eine Person mehreres, zählt die höhere Rolle.
          </p>
        )}
        {canManage && (
          <AddAccess
            place={place}
            peopleOnly={peopleOnly}
            groups={(candidates ?? []).map(({ name }) => name)}
          />
        )}
        {addable?.status === "ok" && (
          <AddAgent
            place={place}
            agents={addable.agents}
            roles={people.roles}
          />
        )}
        <AccessList
          {...shared}
          canManage={canManage}
          readAt={readAt}
          entries={[
            ...groups.groups.map((group) =>
              groupEntry(place.kind, group, groups.roles),
            ),
            ...people.members.map((member) =>
              memberEntry(place.kind, member, people.roles, actor.accountId),
            ),
          ]}
        />
      </section>
    </>
  );
}
