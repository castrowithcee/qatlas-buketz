import { z } from "zod";
import type { Endpoint } from "../contract";

export const plattformEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/openapi.json",
    summary: "This description",
    description: "The OpenAPI document of this API.",
    responses: { 200: z.looseObject({}) },
  },
];
