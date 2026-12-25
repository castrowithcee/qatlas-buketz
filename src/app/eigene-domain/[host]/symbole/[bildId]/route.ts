import { GET as getSymbol } from "@/app/s/[token]/symbole/[bildId]/route";
import { getDomainLink } from "@/lib/shares/domain-serving";

export const dynamic = "force-dynamic";

/** The image beside the name of a page on the domain of a teamspace. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ host: string; bildId: string }> },
): Promise<Response> {
  const { host, bildId } = await params;
  const token = (await getDomainLink(host)) ?? "";
  return getSymbol(request, { params: Promise.resolve({ token, bildId }) });
}
