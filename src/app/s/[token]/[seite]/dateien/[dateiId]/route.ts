import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import { notPublic, publicContent } from "@/app/s/answers";
import { getPublicDownload } from "@/lib/shares/public";

export const dynamic = "force-dynamic";

/** Asks nobody who they are: everybody with the link reads the files that a public page shows. */
export async function GET(
  request: Request,
  {
    params,
  }: { params: Promise<{ token: string; seite: string; dateiId: string }> },
): Promise<Response> {
  const { token, seite, dateiId } = await params;
  const file = await getPublicDownload(token, seite, dateiId);
  if (!file) return notPublic();
  return publicContent(
    await fileContentResponse(
      request,
      file,
      `"${file.sha256}"`,
      false,
      dateiId,
    ),
    file.searchable,
  );
}
