/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Future AGI tracing (OpenTelemetry + gRPC) runs as plain Node packages, not bundled.
  serverExternalPackages: ["@traceai/fi-core", "@grpc/grpc-js", "@grpc/proto-loader"],
};
export default nextConfig;
