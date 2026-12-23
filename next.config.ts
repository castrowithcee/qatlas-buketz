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
  // Former addresses of the board and the table; the query of the request is kept.
  redirects: async () =>
    [
      ["board", "kanban"],
      ["tabelle", "tabelle"],
    ].map(([old, shown]) => ({
      source: `/workspaces/:id/projekte/:projectId/${old}`,
      destination: `/workspaces/:id/projekte/:projectId?darstellung=${shown}`,
      permanent: true,
    })),
};

export default nextConfig;
