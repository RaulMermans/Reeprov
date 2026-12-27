import process from "node:process";

/** @type {import("next").NextConfig} */
const nextConfig = {
  output: "standalone",
  experimental: {
    webpackBuildWorker: false,
  },
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
          },
        ],
      },
    ];
  },
  async rewrites() {
    return [{ source: "/v1/traces", destination: "/api/v1/traces" }];
  },
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
