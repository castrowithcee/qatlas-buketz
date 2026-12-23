import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: "standalone",
  serverExternalPackages: ["pg"],
  // Room for an import file of IMPORT_MAX_BYTES plus the form around it, below the proxy's 10 MB.
  experimental: { serverActions: { bodySizeLimit: "9mb" } },
};

export default nextConfig;
