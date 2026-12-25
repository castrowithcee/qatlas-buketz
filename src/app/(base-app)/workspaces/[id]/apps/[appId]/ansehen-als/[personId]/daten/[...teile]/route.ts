import type { NextRequest } from "next/server";
import { readAppPart } from "@/app/api/v1/apps/parts";
import { ApiError, errorResponse, errors } from "@/lib/api/errors";
import { managesAppIn, WITHOUT_ACCOUNT } from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import { WITHOUT_ACCOUNT_ID } from "@/lib/auth/routes";
import { UUID } from "@/lib/bases/shared";

export const dynamic = "force-dynamic";

/**
 * What the pages of an app load with the eyes of a person, or as everybody gets them without an account. Beside the
 * pages and not in the API, because it is for a session alone and never for a token. It only reads: the choice is a part
 * of this address, and nothing below it takes a change. The database judges with every request whether the account may
 * look at this person, and whether the app is public.
 */
export async function GET(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      id: string;
      appId: string;
      personId: string;
      teile: string[];
    }>;
  },
): Promise<Response> {
  const { id, appId, personId, teile } = await params;
  try {
    const actor = await getSessionActor(request.headers);
    if (!actor) throw errors.unauthenticated();
    const asEverybody = personId === WITHOUT_ACCOUNT_ID;
    if (
      !(asEverybody || UUID.test(personId)) ||
      !(await managesAppIn(actor, id, appId))
    ) {
      throw errors.notFound();
    }
    const path = teile.join("/");
    const response = asEverybody
      ? await readAppPart(request, WITHOUT_ACCOUNT, appId, path)
      : await readAppPart(request, actor, appId, path, personId);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error.init);
    throw error;
  }
}
