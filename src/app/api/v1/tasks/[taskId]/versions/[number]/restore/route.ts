import {
  versionParamsSchema,
  versionRestorationSchema,
} from "@/lib/api/endpoints/aufgaben";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { converting } from "@/app/api/v1/pages/content-answer";
import { prepareRestoredVersion, storeTaskChange } from "@/lib/tasks";
import { answerChange } from "../../../../change-answer";

export const dynamic = "force-dynamic";

const FORBIDDEN = "The account may not restore versions of this task.";

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { taskId, number } = parseInput(
        versionParamsSchema,
        params,
        "parameter",
      );
      const { version } = await parseBody(versionRestorationSchema, request);
      return converting(
        prepareRestoredVersion(
          auth.actor,
          taskId,
          number,
          requestedVersion(request, version),
        ),
      );
    },
  },
  async ({ auth }, prepared) =>
    answerChange(
      prepared.status === "prepared"
        ? await converting(storeTaskChange(auth.actor, prepared.change))
        : prepared,
      FORBIDDEN,
    ),
);
