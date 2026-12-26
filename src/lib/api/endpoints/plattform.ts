import { z } from "zod";
import type { Endpoint } from "../contract";

export const MAX_BATCH_OPERATIONS = 100;

const operationSchema = z
  .strictObject({
    method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
    path: z.string().max(2000).meta({
      description:
        "Path of the operation, for example /api/v1/tasks/<taskId>. Without a query.",
    }),
    body: z.record(z.string(), z.unknown()).optional().meta({
      description:
        "Body of the operation as in a single call. The version of a change belongs in here.",
    }),
  })
  .meta({ description: "One write as it would be sent on its own." });
const groupSchema = z
  .strictObject({
    atomic: z.literal(true),
    operations: z.array(operationSchema).min(1).max(MAX_BATCH_OPERATIONS),
  })
  .meta({
    description: "Operations that are applied together or not at all.",
  });

export type BatchOperation = z.output<typeof operationSchema>;

export const batchSchema = z.strictObject({
  operations: z
    .array(z.union([operationSchema, groupSchema]))
    .min(1)
    .refine(
      (entries) =>
        entries.reduce(
          (sum, entry) =>
            sum + ("atomic" in entry ? entry.operations.length : 1),
          0,
        ) <= MAX_BATCH_OPERATIONS,
      `At most ${MAX_BATCH_OPERATIONS} operations, those in groups included.`,
    )
    .meta({
      description: `Executed one after the other in this order, at most ${MAX_BATCH_OPERATIONS} including those in groups.`,
    }),
});

export const plattformEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/openapi.json",
    summary: "This description",
    description: "The OpenAPI document of this API.",
    responses: { 200: z.looseObject({}) },
  },
  {
    method: "POST",
    path: "/api/v1/batch",
    summary: "Several writes in one call",
    operationKey: true,
    description:
      "Every operation is checked and answered like a single call, and one that fails does not stop the others. If one fails in a group with atomic: true, nothing of the group is applied and the others in it answer 409 group_rolled_back. Answers 200 as soon as the batch itself is valid, so read the status of each result. The batch counts as one request and each operation as one change. Where the limit of changes ends, that operation and all after it answer 429 and are not applied. Repeating the batch with its Idempotency-Key returns the stored results and executes only what ended with a 5xx or 429. An operation cannot refer to the result of another one in the same batch.",
    body: batchSchema,
    responses: {
      200: z.object({
        results: z
          .array(
            z.object({
              status: z
                .int()
                .meta({ description: "HTTP status of the single call." }),
              body: z.unknown().meta({
                description:
                  "Body of the single call, with a failure in the shape of the Error schema. null for none.",
              }),
            }),
          )
          .meta({
            description:
              "One per operation in the order sent, those of a group in its place.",
          }),
      }),
    },
  },
];
