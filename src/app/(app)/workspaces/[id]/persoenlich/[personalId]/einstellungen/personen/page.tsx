import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessList, AddAccess } from "@/app/_ui/place-access-list";
import { memberEntry } from "@/app/_ui/place-access-text";
import type { Actor } from "@/lib/auth/actor";
import { listPersonalMembers } from "@/lib/personal";
import { requirePersonal } from "../../personal";

export const metadata: Metadata = { title: "Personen – Buketz" };

async function readPeople(actor: Actor, personalId: string) {
  // Before reading, so that an answer from after it counts as newer.
  const readAt = Date.now();
  return { people: await listPersonalMembers(actor, personalId), readAt };
}

export default async function PersonalAccessPage({
  params,
}: {
  params: Promise<{ id: string; personalId: string }>;
}) {
  const { id, personalId } = await params;
  const { actor } = await requirePersonal(id, personalId);
  const { people, readAt } = await readPeople(actor, personalId);
  if (people.status !== "ok") notFound();
  const { members, roles, canManage } = people;
  const place = { kind: "personal" as const, id: personalId };
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-[0.9375rem] font-semibold">Zugriff</h2>
      {canManage && <AddAccess place={place} groups={[]} />}
      <AccessList
        accountId={actor.accountId}
        place={place}
        canManage={canManage}
        readAt={readAt}
        order={roles.map((role) => role.id)}
        entries={members.map((member) =>
          memberEntry("personal", member, roles, actor.accountId),
        )}
      />
    </section>
  );
}
