import { readAppPart } from "@/app/api/v1/apps/parts";
import { notPublic } from "@/app/s/answers";
import { ApiError } from "@/lib/api/errors";
import { WITHOUT_ACCOUNT } from "@/lib/apps";

export const dynamic = "force-dynamic";

/**
 * What the pages of a public app load, the same for everybody: who asks does not get past src/proxy.ts. The database
 * judges with every request whether the app is public.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ appId: string; teile: string[] }> },
): Promise<Response> {
  const { appId, teile } = await params;
  try {
    return await readAppPart(request, WITHOUT_ACCOUNT, appId, teile.join("/"));
  } catch (error) {
    // Nor is anybody told what was wrong with the request.
    if (error instanceof ApiError && error.init.status < 500) {
      return notPublic();
    }
    throw error;
  }
}
