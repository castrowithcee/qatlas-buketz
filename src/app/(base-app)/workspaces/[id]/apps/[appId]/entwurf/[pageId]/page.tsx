import { DraftScreen } from "../draft-screen";

export default async function AppDraftOfPage({
  params,
}: {
  params: Promise<{ id: string; appId: string; pageId: string }>;
}) {
  return <DraftScreen {...await params} />;
}
