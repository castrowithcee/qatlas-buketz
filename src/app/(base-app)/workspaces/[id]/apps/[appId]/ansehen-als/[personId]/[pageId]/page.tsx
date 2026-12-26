import { appAsMetadata, AppAsScreen } from "../../../app-screen";

type Props = {
  params: Promise<{
    id: string;
    appId: string;
    personId: string;
    pageId: string;
  }>;
};

export const generateMetadata = async ({ params }: Props) =>
  appAsMetadata(await params);

export default async function AppPageAs({ params }: Props) {
  return <AppAsScreen {...await params} />;
}
