import { redirect } from "next/navigation";
import { baseTablePath, baseTablesPath } from "@/lib/auth/routes";
import { requireBase } from "./base";

export default async function BaseStartPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { base } = await requireBase(id, baseId);
  const first = base.tables[0];
  redirect(
    first ? baseTablePath(id, baseId, first.id) : baseTablesPath(id, baseId),
  );
}
