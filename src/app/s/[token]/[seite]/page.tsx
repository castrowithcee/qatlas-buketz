import { PublicPage, publicMetadata } from "../public-page";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string; seite: string }> };

const addressOf = async ({ params }: Props) => {
  const { token, seite } = await params;
  return { token, pageId: seite };
};

export const generateMetadata = async (props: Props) =>
  publicMetadata(await addressOf(props));

export default async function PublicSubpagePage(props: Props) {
  return <PublicPage {...await addressOf(props)} />;
}
