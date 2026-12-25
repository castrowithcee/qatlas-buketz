import {
  appMetadata,
  AppScreen,
} from "../../workspaces/[id]/apps/[appId]/app-screen";
import { leadToAddress } from "../../workspaces/[id]/apps/[appId]/opened";

type Props = {
  params: Promise<{ adresse: string }>;
  searchParams: Promise<{ eintrag?: string | string[] }>;
};

export const generateMetadata = async ({ params }: Props) =>
  appMetadata(await params);

export default async function FirstAppPage({ params, searchParams }: Props) {
  const { adresse } = await params;
  await leadToAddress(adresse, undefined, searchParams);
  return <AppScreen {...await params} />;
}
