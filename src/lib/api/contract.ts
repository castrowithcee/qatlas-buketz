import { z } from "zod";

/**
 * What every endpoint file under endpoints/ builds on. The zod schemas of an endpoint validate
 * requests in its route handler and are turned into the description at /api/v1/openapi.json.
 */

export const API_RATE_LIMIT = { window: 60, max: 120 } as const;

export const errorSchema = z.object({
  error: z.object({
    code: z.string().meta({ description: "Stable, machine readable." }),
    message: z.string().meta({ description: "For people." }),
    field: z
      .string()
      .optional()
      .meta({ description: "The offending parameter or field, if any." }),
    next: z.string().meta({ description: "The next permitted step." }),
  }),
});

export type Endpoint = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path parameters in braces, each with an entry in params: /api/v1/things/{thingId}. */
  path: string;
  summary: string;
  description: string;
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** Success responses by status, null for one without a body. */
  responses: Partial<Record<200 | 201, z.ZodType>> & { 204?: null };
  /** Errors beyond 400, 401, 403, 404 and 429, which every endpoint describes. */
  errors?: readonly (409 | 422)[];
};
