import { throwRefusal } from "@/app/api/v1/files/upload";
import { fileRestorationParamsSchema } from "@/lib/api/endpoints/dateien";
import { parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { discardFiles, prepareFileRestore, releaseUpload } from "@/lib/files";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { fileId, number } = parseInput(
        fileRestorationParamsSchema,
        params,
        "parameter",
      );
      const version = requestedVersion(request);
      const result = await prepareFileRestore(
        auth.actor,
        fileId,
        number,
        version,
      );
      return result.status === "prepared" ? result : throwRefusal(result);
    },
    discard: ({ auth }, prepared) => discardFiles(auth.actor, [prepared]),
  },
  async ({ auth }, { upload, content }) => {
    const result = await releaseUpload(auth.actor, upload, content);
    return result.status === "released"
      ? Response.json(result.file, { status: 201 })
      : throwRefusal(result);
  },
);
