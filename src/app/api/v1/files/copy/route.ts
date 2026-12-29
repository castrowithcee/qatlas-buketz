import { countItems } from "@/app/api/v1/files/items";
import { namedFilePlace } from "@/app/api/v1/files/place";
import { fileCopySchema } from "@/lib/api/endpoints/dateiablage";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { copyFiles, discardCopies, prepareFilesCopy } from "@/lib/files";
import { throwCopyRefusal } from "./refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "any",
    changes: countItems,
    prepare: async ({ request, auth }) => {
      const body = await parseBody(fileCopySchema, request);
      const { files, folders, folderId } = body;
      const target = { ...namedFilePlace(body)!, folderId };
      const result = await prepareFilesCopy(auth.actor, {
        ...{ files, folders, target },
      });
      return result.status === "prepared" ? result : throwCopyRefusal(result);
    },
    discard: ({ auth }, { copies }) => discardCopies(auth.actor, copies),
  },
  async ({ auth }, prepared) => {
    const result = await copyFiles(auth.actor, prepared);
    if (result.status !== "copied") return throwCopyRefusal(result);
    const { files, folders, skipped } = result;
    return Response.json({ files, folders, skipped }, { status: 201 });
  },
);
