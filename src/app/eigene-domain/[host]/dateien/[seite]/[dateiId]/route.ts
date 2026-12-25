import { GET as getFile } from "@/app/s/[token]/[seite]/dateien/[dateiId]/route";
import { getDomainLink } from "@/lib/shares/domain-serving";

export const dynamic = "force-dynamic";

/** A file that a page on the domain of a teamspace shows. */
export async function GET(
  request: Request,
  {
    params,
  }: { params: Promise<{ host: string; seite: string; dateiId: string }> },
): Promise<Response> {
  const { host, ...asked } = await params;
  const token = (await getDomainLink(host)) ?? "";
  return getFile(request, { params: Promise.resolve({ token, ...asked }) });
}
