import { PublicPage, publicMetadata } from "./public-page";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }> };

export const generateMetadata = async ({ params }: Props) =>
  publicMetadata({ ...(await params), pageId: null });

export default async function PublicSharePage({ params }: Props) {
  return <PublicPage {...await params} pageId={null} />;
}
