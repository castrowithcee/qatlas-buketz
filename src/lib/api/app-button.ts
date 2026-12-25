import type { PressAppButtonResult } from "@/lib/apps";
import { ApiError, errors } from "./errors";

/** The same for a button with a chosen entry and for one that has its own. */
export function pressedResponse(result: PressAppButtonResult): Response {
  switch (result.status) {
    case "pressed":
      return Response.json(result.run);
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account only reads in this app.");
    case "unavailable":
      throw new ApiError({
        status: 409,
        code: "button_unavailable",
        message: "The button does nothing at the moment.",
        next: "Try it later. A manager of the base sets up its rule.",
      });
  }
}
