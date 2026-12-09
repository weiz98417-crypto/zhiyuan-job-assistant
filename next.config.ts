import type { NextConfig } from "next";
import { networkInterfaces } from "os";

function localIPv4Hosts(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((items) => items || [])
    .filter((item) => item.family === "IPv4" && !item.internal)
    .map((item) => item.address);
}

const nextConfig: NextConfig = {
  images: { remotePatterns: [] },
  // Test evidence, browser profiles, and local build logs live under .private and are
  // not part of the app. Tracing them makes `next build` fail on locked Chromium cache
  // files and can leak local test data into the build output.
  outputFileTracingExcludes: { "*": [".private/**/*"] },
  // pdfjs resolves its worker as a sibling asset at runtime; bundling it moves the
  // module but not the worker file, which breaks every text PDF under `next build`.
  serverExternalPackages: ["@napi-rs/canvas", "pdf-parse", "pdfjs-dist"],
  allowedDevOrigins: Array.from(new Set([
    "localhost",
    "127.0.0.1",
    ...localIPv4Hosts(),
  ])),
};

export default nextConfig;
