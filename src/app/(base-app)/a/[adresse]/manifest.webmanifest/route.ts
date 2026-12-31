import type { MetadataRoute } from "next";
import commonManifest from "@/app/manifest";
import { appAddressPath, appIconPath } from "@/lib/auth/routes";
import { readDeviceLook } from "../look";

export const dynamic = "force-dynamic";

/** The app as one of its own on a device, and Qatlas One itself for whoever may not know it. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ adresse: string }> },
): Promise<Response> {
  const found = await readDeviceLook(request, (await params).adresse);
  return new Response(
    JSON.stringify(
      found ? manifestOf(found.address, found.look) : commonManifest(),
    ),
    { headers: { "Content-Type": "application/manifest+json" } },
  );
}

function manifestOf(
  address: string,
  { name, color }: { name: string; color: string | null },
): MetadataRoute.Manifest {
  const path = appAddressPath(address);
  const { theme_color: accent, ...common } = commonManifest();
  return {
    ...common,
    name,
    short_name: name,
    start_url: path,
    scope: path,
    theme_color: color ?? accent,
    icons: [
      { src: appIconPath(address, "192"), sizes: "192x192", type: "image/png" },
      { src: appIconPath(address, "512"), sizes: "512x512", type: "image/png" },
      {
        src: appIconPath(address, "maskable"),
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
