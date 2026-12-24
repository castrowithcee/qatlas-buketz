import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: "standalone",
  serverExternalPackages: ["pg"],
  // Keeps libvips out of the image: it is LGPL, and icons render without it.
  images: { unoptimized: true },
  outputFileTracingExcludes: {
    "**": ["node_modules/sharp/**", "node_modules/@img/**"],
  },
  // Room for an import file of IMPORT_MAX_BYTES plus the form around it, below the proxy's 10 MB.
  experimental: { serverActions: { bodySizeLimit: "9mb" } },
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

export default nextConfig;
