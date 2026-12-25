import { leadFromWorkspace } from "../../opened";

/** The former address, which nobody has to learn anew. */
export default async function FormerAppPagePath({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; appId: string; pageId: string }>;
  searchParams: Promise<{ eintrag?: string | string[] }>;
}) {
  const { id, appId, pageId } = await params;
  return leadFromWorkspace(id, appId, pageId, searchParams);
}
