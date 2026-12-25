import { readAppPart } from "@/app/api/v1/apps/parts";
import { readFormPart, sendFormPart } from "@/app/app-daten/forms";
import { notPublic } from "@/app/s/answers";
import { ApiError } from "@/lib/api/errors";
import { WITHOUT_ACCOUNT } from "@/lib/apps";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ appId: string; teile: string[] }> };

/**
 * What the pages of a public app load, the same for everybody: who asks does not get past src/proxy.ts. The database
 * judges with every request whether the app is public.
 */
export async function GET(
  request: Request,
  { params }: Context,
): Promise<Response> {
  const { appId, teile } = await params;
  const path = teile.join("/");
  try {
    return (
      (await readFormPart(request, appId, path)) ??
      (await readAppPart(request, WITHOUT_ACCOUNT, appId, path))
    );
  } catch (error) {
    // Nor is anybody told what was wrong with the request.
    if (error instanceof ApiError && error.init.status < 500) {
      return notPublic();
    }
    throw error;
  }
}

/** The one thing that is sent, see isPublicFormPath. */
export async function POST(
  request: Request,
  { params }: Context,
): Promise<Response> {
  const { appId, teile } = await params;
  return sendFormPart(request, appId, teile.join("/"));
}
