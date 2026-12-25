import { DraftScreen } from "./draft-screen";

export default async function AppDraftPage({
  params,
}: {
  params: Promise<{ id: string; appId: string }>;
}) {
  return <DraftScreen {...await params} />;
}
