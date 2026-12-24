import { baseEntryFileRefusal } from "@/app/api/v1/bases/answer";
import { baseEntryAttachmentParamsSchema } from "@/lib/api/endpoints/base-entry-files";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { detachEntryFile } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const DELETE = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { fileId, ...ref } = parseInput(
    baseEntryAttachmentParamsSchema,
    params,
    "parameter",
  );
  const result = await detachEntryFile(auth.actor, ref, fileId);
  if (result.status !== "detached") throw baseEntryFileRefusal(result);
  return new Response(null, { status: 204 });
});
