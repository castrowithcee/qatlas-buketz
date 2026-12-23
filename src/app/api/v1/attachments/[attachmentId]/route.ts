import { attachmentParamsSchema } from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { detachFile, getAttachment } from "@/lib/files";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { attachmentId } = parseInput(
    attachmentParamsSchema,
    params,
    "parameter",
  );
  const attachment = await getAttachment(auth.actor, attachmentId);
  if (!attachment) throw errors.notFound();
  return Response.json(attachment);
});

export const DELETE = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { attachmentId } = parseInput(
    attachmentParamsSchema,
    params,
    "parameter",
  );
  const { status } = await detachFile(auth.actor, attachmentId);
  switch (status) {
    case "detached":
      return new Response(null, { status: 204 });
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this project.");
  }
});
