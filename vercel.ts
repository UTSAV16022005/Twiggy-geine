// Vercel builds the web client. Express and its SQLite file stay on one host.
const backend = new URL(process.env.BACKEND_URL?.trim() || "about:blank");
if (
  backend.protocol !== "https:" ||
  !backend.hostname.endsWith(".onrender.com") ||
  backend.username || backend.password || backend.port ||
  backend.pathname !== "/" || backend.search || backend.hash
) {
  throw new Error("Set BACKEND_URL to the HTTPS URL of your Render web service.");
}

export const config = {
  framework: "vite",
  buildCommand: "npm run build",
  outputDirectory: "dist",
  rewrites: ["/api/:path*", "/mcp", "/health", "/ready"].map((source) => ({
    source,
    destination: backend.origin + source,
  })),
  headers: [{
    source: "/(.*)",
    headers: [
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self)" },
      { key: "Content-Security-Policy", value: "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'" },
    ],
  }],
};
