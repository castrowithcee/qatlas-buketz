import { randomUUID } from "node:crypto";
import { csvImportSchema } from "@/lib/api/endpoints/uebernahme";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { convertCsv, createImport, decodeCsv } from "@/lib/import";
import { readingCsv, requireImportSize } from "../upload";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    await requireImportSize(request);
    const { file, ...options } = await parseBody(csvImportSchema, request);
    const converted = readingCsv(() =>
      convertCsv(
        decodeCsv(Buffer.from(file, "base64")),
        options,
        () => `row-${randomUUID()}`,
      ),
    );
    const result = await createImport(
      auth.actor,
      projectId,
      converted.file,
      converted.csv,
    );
    switch (result.status) {
      case "created":
        return Response.json(result.import, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
    }
  },
);
