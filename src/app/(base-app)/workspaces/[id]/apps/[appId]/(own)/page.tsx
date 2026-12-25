import { appMetadata, AppScreen } from "../app-screen";

type Props = { params: Promise<{ id: string; appId: string }> };

export const generateMetadata = async ({ params }: Props) =>
  appMetadata(await params);

export default async function FirstAppPage({ params }: Props) {
  return <AppScreen {...await params} />;
}
