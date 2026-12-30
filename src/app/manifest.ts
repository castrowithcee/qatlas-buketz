import type { MetadataRoute } from "next";
import { ICON_PATHS } from "@/lib/auth/routes";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Qatlas One",
    short_name: "Qatlas One",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#2f5fd0",
    icons: [
      { src: ICON_PATHS.small, sizes: "192x192", type: "image/png" },
      { src: ICON_PATHS.large, sizes: "512x512", type: "image/png" },
      {
        src: ICON_PATHS.maskable,
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
