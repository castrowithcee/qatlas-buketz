import { formerAppMetadata, leadFromWorkspace } from "../opened";

export const generateMetadata = formerAppMetadata;

/** The former address, which nobody has to learn anew. */
export default async function FormerAppPath({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; appId: string }>;
  searchParams: Promise<{ eintrag?: string | string[] }>;
}) {
  const { id, appId } = await params;
  return leadFromWorkspace(id, appId, undefined, searchParams);
}
