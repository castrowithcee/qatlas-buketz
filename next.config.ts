import { cpSync, rmSync } from "node:fs";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import {
  PHASE_DEVELOPMENT_SERVER,
  PHASE_PRODUCTION_BUILD,
} from "next/constants";
import { SECURITY_HEADERS } from "./src/lib/security-headers";

/**
 * The fonts of boards as files of the app, taken from the installed package. Without them the package asks a server
 * of somebody else.
 */
function copyBoardFonts() {
  const target = "public/excalidraw/fonts";
  rmSync(target, { recursive: true, force: true });
  cpSync("node_modules/@excalidraw/excalidraw/dist/prod/fonts", target, {
    recursive: true,
    // GPL-2.0, and shown by nobody: see SHOWN_FONTS of the editor.
    filter: (file) => !file.endsWith("/Liberation"),
  });
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: "standalone",
  serverExternalPackages: ["pg"],
  // Keeps libvips out of the image: it is LGPL, and icons render without it.
  images: { unoptimized: true },
  outputFileTracingExcludes: {
    "**": ["node_modules/sharp/**", "node_modules/@img/**"],
  },
  // Read by src/lib/symbols/shape.ts, which nothing in the code imports.
  outputFileTracingIncludes: {
    "/a/*/symbol/*": ["src/lib/symbols/symbols.svg"],
  },
  experimental: {
    // Room for an import file of IMPORT_MAX_BYTES plus the form around it, below the proxy's 10 MB.
    serverActions: { bodySizeLimit: "9mb" },
    // Dependabot proposes updates. With this on, `next dev` writes instructions to upgrade into AGENTS.md.
    agentUpgrade: false,
  },
  headers: async () => [
    {
      // For every answer. Where a policy of its own names frame-ancestors, browsers go by that alone.
      source: "/:path*",
      headers: Object.entries({
        "X-Frame-Options": "SAMEORIGIN",
        ...SECURITY_HEADERS,
      }).map(([key, value]) => ({ key, value })),
    },
    {
      // Their names stay the same for the same content, all but a few.
      source: "/excalidraw/:path*",
      headers: [{ key: "Cache-Control", value: "public, max-age=604800" }],
    },
  ],
  // Former addresses; the query of the request is kept.
  redirects: async () =>
    [
      ["projekte/:projectId/board", "projekte/:projectId?darstellung=kanban"],
      [
        "projekte/:projectId/tabelle",
        "projekte/:projectId?darstellung=tabelle",
      ],
      [
        "wissen/:teamspaceId/mitglieder",
        "wissen/:teamspaceId/einstellungen/personen",
      ],
      ...[
        "projekte/:projectId/dokumentation/:pageId",
        "wissen/:teamspaceId/seiten/:pageId",
      ].flatMap((page) => [
        [`${page}/versionen`, `${page}/verlauf`],
        [`${page}/versionen/:number`, `${page}/verlauf?bis=:number`],
      ]),
    ].map(([source, destination]) => ({
      source: `/workspaces/:id/${source}`,
      destination: `/workspaces/:id/${destination}`,
      permanent: true,
    })),
};

const withMessages = createNextIntlPlugin("./src/i18n/request.ts");

export default function config(phase: string): NextConfig {
  if (phase === PHASE_PRODUCTION_BUILD || phase === PHASE_DEVELOPMENT_SERVER) {
    copyBoardFonts();
  }
  return withMessages(nextConfig);
}
