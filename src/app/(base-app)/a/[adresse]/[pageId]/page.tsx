import {
  appMetadata,
  AppScreen,
} from "../../../workspaces/[id]/apps/[appId]/app-screen";
import { leadToAddress } from "../../../workspaces/[id]/apps/[appId]/opened";

type Props = {
  params: Promise<{ adresse: string; pageId: string }>;
  searchParams: Promise<{ eintrag?: string | string[] }>;
};

export const generateMetadata = async ({ params }: Props) =>
  appMetadata(await params);

export default async function AppPage({ params, searchParams }: Props) {
  const { adresse, pageId } = await params;
  await leadToAddress(adresse, pageId, searchParams);
  return <AppScreen {...await params} />;
}
