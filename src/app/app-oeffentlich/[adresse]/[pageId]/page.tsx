import { ENTRY_PARAM } from "@/lib/auth/routes";
import { leadToPublicAddress } from "../opened";
import { publicAppMetadata, PublicAppScreen } from "../public-screen";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ adresse: string; pageId: string }>;
  searchParams: Promise<{ [ENTRY_PARAM]?: string | string[] }>;
};

export const generateMetadata = async ({ params }: Props) =>
  publicAppMetadata(await params);

export default async function PublicAppPage({ params, searchParams }: Props) {
  await leadToPublicAddress(await params, searchParams);
  return <PublicAppScreen {...await params} />;
}
