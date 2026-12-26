import { converting } from "@/app/api/v1/pages/content-answer";
import { throwPagesMoveRefusal } from "@/app/api/v1/pages/move/request";
import { namedPlace } from "@/app/api/v1/pages/place";
import { throwPlaceMoveRefusal } from "@/app/api/v1/pages/refusal";
import { countNamed } from "@/lib/api/changes";
import { pagesMovePreviewSchema } from "@/lib/api/endpoints/uebergabe";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { discardCopies } from "@/lib/files";
import {
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
  copyPages,
  PAGE_MOVE_MAX_NAMED,
  preparePagesCopy,
  type PagesCopyRefusal,
} from "@/lib/pages";

export const dynamic = "force-dynamic";

function throwCopyRefusal(refusal: PagesCopyRefusal): never {
  switch (refusal.status) {
    case "too_many_pages":
      throw errors.conflict(
        `Nothing was created. One call copies at most ${COPY_MAX_PAGES} pages with those below.`,
        "pages",
        "Copy them in several steps.",
      );
    case "too_much_to_copy":
      throw errors.conflict(
        `Nothing was created. One call copies at most ${COPY_MAX_FILES} files with ${COPY_MAX_BYTES} bytes together.`,
        "pages",
        "Copy the pages in several steps.",
      );
    case "pages_unchangeable":
      throw errors.conflict(
        "Nothing was created. One of the pages cannot be copied, because it is too large or was written by a newer version of the app.",
        "pages",
        "Leave that page out.",
      );
    case "copy_failed":
      throw errors.unavailable(
        undefined,
        "Nothing was created. The files could not be copied, because the storage did not take or give their contents.",
      );
    case "unknown_parent":
      throw new Error("Refused a parent that was not asked for");
    case "wrong_number":
      return throwPagesMoveRefusal({ status: refusal.status });
    default:
      return throwPlaceMoveRefusal({ status: refusal.status });
  }
}

export const POST = apiRoute(
  {
    access: "any",
    changes: countNamed("pages", PAGE_MOVE_MAX_NAMED),
    prepare: async ({ request, auth }) => {
      const body = await parseBody(pagesMovePreviewSchema, request);
      const result = await converting(
        preparePagesCopy(auth.actor, body.pages, namedPlace(body)!),
      );
      return result.status === "prepared" ? result : throwCopyRefusal(result);
    },
    discard: ({ auth }, { files }) => discardCopies(auth.actor, files),
  },
  async ({ auth }, prepared) => {
    const result = await converting(copyPages(auth.actor, prepared));
    if (result.status !== "copied") return throwCopyRefusal(result);
    const { pages, total, files } = result;
    return Response.json({ pages, total, files }, { status: 201 });
  },
);
