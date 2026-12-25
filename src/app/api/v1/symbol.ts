import { createHash } from "node:crypto";
import {
  symbolChangeSchema,
  symbolParamsSchemas,
} from "@/lib/api/endpoints/symbole";
import { ApiError, errors } from "@/lib/api/errors";
import { runUpload } from "@/lib/api/idempotency";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import { deliveryHeaders } from "@/lib/files/rules";
import {
  changeSymbol,
  getSymbol,
  getSymbolImage,
  removeSymbolImage,
  setSymbolImage,
  SYMBOL_IMAGE_MAX_BYTES,
  SYMBOL_IMAGE_TYPES,
  type ChangeSymbolResult,
  type SetSymbolImageResult,
  type SymbolImageType,
  type SymbolState,
  type SymbolTarget,
  type SymbolTargetKind,
} from "@/lib/symbols";

/** The handlers for symbols, shared by the routes of everything that has one. */

const targetOf = (
  kind: SymbolTargetKind,
  params: ApiContext["params"],
): SymbolTarget => ({
  kind,
  id: Object.values(
    parseInput(symbolParamsSchemas[kind], params, "parameter"),
  )[0]!,
});

const tooLarge = () =>
  errors.tooLarge(
    `The image is larger than ${SYMBOL_IMAGE_MAX_BYTES} bytes.`,
    "body",
    "Reduce the image and send it with a new Idempotency-Key.",
  );

/** The answer, or the refusal thrown, so that the transaction with its Idempotency-Key rolls back. */
function answer(
  kind: SymbolTargetKind,
  result: ChangeSymbolResult | SetSymbolImageResult,
): Response {
  switch (result.status) {
    case "changed":
      return Response.json(result.symbol satisfies SymbolState);
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        `The account may not choose the symbol of this ${kind}.`,
      );
    case "restricted":
      throw kind === "base"
        ? errors.baseProtected("restricted")
        : errors.pageRestricted();
    case "locked":
      throw kind === "base"
        ? errors.baseProtected("locked")
        : errors.pageLocked();
    case "archived":
      throw errors.conflict(
        "What is in an archived place can only be read.",
        "place",
        "Bring the place back first.",
      );
    case "totp_required":
      throw errors.totpRequired();
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "invalid_color":
      throw errors.invalidRequest("The color is not #rrggbb.", "color");
    case "unknown_icon":
      throw new ApiError({
        status: 400,
        code: "unknown_icon",
        message: "There is no such icon.",
        field: "icon",
        next: "Name another icon of Lucide, only a selection of them is there.",
      });
    case "no_image":
      throw new ApiError({
        status: 400,
        code: "no_image",
        message: "There is no image to show.",
        field: "showsImage",
        next: "Set the image first.",
      });
    case "unsupported_type":
      throw new ApiError({
        status: 400,
        code: "unsupported_type",
        message: "The content is no PNG, JPEG or WebP image.",
        field: "body",
        next: "Convert the image and send it with a new Idempotency-Key.",
      });
    case "too_large":
      throw tooLarge();
  }
}

export const getHandler =
  (kind: SymbolTargetKind) =>
  async ({ auth, params }: ApiContext) => {
    const symbol = await getSymbol(auth.actor, targetOf(kind, params));
    if (!symbol) throw errors.notFound();
    return Response.json(symbol);
  };

export const changeHandler =
  (kind: SymbolTargetKind) =>
  async ({ request, auth, params }: ApiContext) => {
    const target = targetOf(kind, params);
    const { version, ...change } = await parseBody(symbolChangeSchema, request);
    return answer(
      kind,
      await changeSymbol(auth.actor, target, {
        ...change,
        version: requestedVersion(request, version),
      }),
    );
  };

/** What delivers an image, in a page or on its own: never as anything else than an image. */
export const symbolImageHeaders = (contentType: string) =>
  deliveryHeaders(
    {
      name: `symbol.${SYMBOL_IMAGE_TYPES[contentType as SymbolImageType]}`,
      contentType,
    },
    true,
  );

export const getImageHandler =
  (kind: SymbolTargetKind) =>
  async ({ auth, params }: ApiContext) => {
    const symbol = await getSymbol(auth.actor, targetOf(kind, params));
    const image =
      symbol?.image && (await getSymbolImage(auth.actor, symbol.image.id));
    if (!image) throw errors.notFound();
    return new Response(new Uint8Array(image.content), {
      headers: symbolImageHeaders(image.contentType),
    });
  };

/** For a route with idempotent "upload": the body goes past the proxy, so nothing else limits it. */
export const setImageHandler =
  (kind: SymbolTargetKind) =>
  ({ request, auth: { actor }, params, charge }: ApiContext) =>
    runUpload(request, actor, {
      maxBytes: SYMBOL_IMAGE_MAX_BYTES,
      charge: () => charge(1),
      begin: async () => {
        const target = targetOf(kind, params);
        const version = requestedVersion(request);
        if (
          Number(request.headers.get("content-length")) > SYMBOL_IMAGE_MAX_BYTES
        ) {
          throw tooLarge();
        }
        return { target, version };
      },
      receive: async (_, body) => {
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of body) {
          size += chunk.byteLength;
          if (size > SYMBOL_IMAGE_MAX_BYTES) throw tooLarge();
          chunks.push(chunk);
        }
        const content = Buffer.concat(chunks);
        const sha256 = createHash("sha256").update(content).digest("hex");
        return { content, sha256 };
      },
      release: async ({ target, version }, { content }) =>
        answer(kind, await setSymbolImage(actor, target, { version, content })),
      // Nothing was kept.
      discard: async () => {},
    });

export const removeImageHandler =
  (kind: SymbolTargetKind) =>
  async ({ request, auth, params }: ApiContext) =>
    answer(
      kind,
      await removeSymbolImage(
        auth.actor,
        targetOf(kind, params),
        requestedVersion(request),
      ),
    );
