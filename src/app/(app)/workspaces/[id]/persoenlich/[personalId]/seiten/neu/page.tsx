import { leaveNewPageAddress } from "@/app/_ui/place-pages";
import { requirePersonal } from "../../personal";

export default async function NewPageInPersonalAreaPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; personalId: string }>;
  searchParams: Promise<{ unter?: string | string[] }>;
}) {
  const { id, personalId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return leaveNewPageAddress({
    actor,
    workspaceId: id,
    place: { kind: "personal", id: personal.id, name: personal.name },
    parentId: (await searchParams).unter,
  });
}
