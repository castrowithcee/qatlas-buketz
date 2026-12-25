import { appMetadata, AppScreen } from "../../app-screen";

type Props = { params: Promise<{ id: string; appId: string; pageId: string }> };

export const generateMetadata = async ({ params }: Props) =>
  appMetadata(await params);

export default async function AppPage({ params }: Props) {
  return <AppScreen {...await params} />;
}
