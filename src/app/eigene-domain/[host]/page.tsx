import { PublicPage, publicMetadata } from "@/app/s/[token]/public-page";
import { domainPage } from "./address";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ host: string }> };

export const generateMetadata = async ({ params }: Props) =>
  publicMetadata(await domainPage((await params).host));

export default async function DomainHomePage({ params }: Props) {
  return <PublicPage {...await domainPage((await params).host)} />;
}
