import { requireAppEditor } from "./edited";

/** The layout shows it. A layout is no access barrier, so that every page checks itself. */
export default async function AppEditorPage({
  params,
}: {
  params: Promise<{ id: string; appId: string }>;
}) {
  const { id, appId } = await params;
  await requireAppEditor(id, appId);
  return null;
}
