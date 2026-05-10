import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";

export default function nextConfig(phase) {
  return {
    transpilePackages: ["@devops-agent/shared"],
    output: "standalone",
    // Keep dev and production build artifacts isolated so `next build`
    // cannot corrupt the running `next dev` server and vice versa.
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? ".next-dev" : ".next"
  };
}
