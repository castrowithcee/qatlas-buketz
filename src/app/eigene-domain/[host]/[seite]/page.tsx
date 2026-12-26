import { PublicPage, publicMetadata } from "@/app/s/[token]/public-page";
import { domainPage } from "../address";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ host: string; seite: string }> };

const addressOf = async ({ params }: Props) => {
  const { host, seite } = await params;
  return domainPage(host, seite);
};

export const generateMetadata = async (props: Props) =>
  publicMetadata(await addressOf(props));

export default async function DomainPage(props: Props) {
  return <PublicPage {...await addressOf(props)} />;
}
