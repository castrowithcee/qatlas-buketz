import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { readPeopleList, type SearchParams } from "@/app/_ui/people-list";
import { MorePeople, PeopleListSearch } from "@/app/_ui/people-list-search";
import { AccessList, AddAccess } from "@/app/_ui/place-access-list";
import { memberEntry } from "@/app/_ui/place-access-text";
import type { Actor } from "@/lib/auth/actor";
import { listPersonalMembersPage } from "@/lib/personal";
import { getPlaceMemberSummary } from "@/lib/places";
import { requirePersonal } from "../../personal";

export const metadata: Metadata = { title: "Personen – Qatlas One" };

async function readPeople(
  actor: Actor,
  personalId: string,
  { text, shown }: { text: string; shown: number },
) {
  // Before reading, so that an answer from after it counts as newer.
  const readAt = Date.now();
  const [page, summary] = await Promise.all([
    listPersonalMembersPage(actor, personalId, {
      limit: shown,
      after: null,
      search: text,
    }),
    getPlaceMemberSummary("personal", actor, personalId, text),
  ]);
  return page && summary && { ...page, ...summary, readAt };
}

export default async function PersonalAccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; personalId: string }>;
  searchParams: SearchParams;
}) {
  const { id, personalId } = await params;
  const { actor } = await requirePersonal(id, personalId);
  const asked = await readPeopleList(searchParams);
  const people = await readPeople(actor, personalId, asked);
  if (!people) notFound();
  const { items, roles, canManage, total, readAt } = people;
  const query = { ...asked, roleId: null, groupId: null };
  const place = { kind: "personal" as const, id: personalId };
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-[0.9375rem] font-semibold">Zugriff</h2>
      {canManage && <AddAccess place={place} groups={[]} />}
      <PeopleListSearch what="Personen" query={query} total={total} />
      <AccessList
        accountId={actor.accountId}
        place={place}
        canManage={canManage}
        readAt={readAt}
        entries={items.map((member) =>
          memberEntry("personal", member, roles, actor.accountId),
        )}
      />
      <MorePeople
        what="Personen"
        query={query}
        count={items.length}
        total={total}
      />
    </section>
  );
}
