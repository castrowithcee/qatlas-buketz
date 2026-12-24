import { pushSubscriptionSchema } from "@/lib/api/endpoints/zusammenarbeit";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getSessionFor } from "@/lib/auth/access";
import {
  listPushDevices,
  pushDeviceName,
  signUpPushDevice,
} from "@/lib/notifications/push/devices";
import { MAX_PUSH_DEVICES } from "@/lib/notifications/rules";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, async ({ auth }) =>
  Response.json({ data: await listPushDevices(auth.actor) }),
);

export const POST = apiRoute(
  {
    access: "session",
    // Not in the transaction of the write, which must not wait for another connection.
    prepare: async ({ request }) => {
      const session = await getSessionFor(request.headers);
      if (!session) throw errors.unauthenticated();
      return session.session.id;
    },
  },
  async ({ request, auth }, sessionId) => {
    const { name, ...subscription } = await parseBody(
      pushSubscriptionSchema,
      request,
    );
    const result = await signUpPushDevice(
      auth.actor,
      sessionId,
      subscription,
      name ?? pushDeviceName(request.headers.get("user-agent")),
    );
    switch (result.status) {
      case "signed_up":
        return Response.json(result.device, { status: 201 });
      case "invalid":
        throw errors.invalidRequest(
          result.field === "endpoint"
            ? "Expected the address of a push service with https. Private networks are refused."
            : "These are not the keys of a push subscription.",
          result.field,
        );
      case "other_key":
        throw errors.conflict(
          "The subscription was not made with the current key of the instance.",
          "publicKey",
          "Read pushPublicKey from GET /api/v1/notifications/settings and subscribe again. Null means that the instance sends nothing to phones.",
        );
      case "limit_reached":
        throw errors.conflict(
          `The account has ${MAX_PUSH_DEVICES} devices already.`,
          undefined,
          "Remove one that is no longer used.",
        );
    }
  },
);
