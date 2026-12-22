import "./loadEnv";
import express from "express";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { createAgentsFactsHandler } from "../agentsFacts";
import { serveStatic, setupVite } from "./vite";
import { createSecurityHeaders } from "./securityHeaders";
import { assertProductionSecrets } from "./env";
import { API_RATE_LIMIT, MAX_API_BATCH, STATIC_RATE_LIMIT, createRateLimiter } from "./rateLimit";
import { requireCloudflareOrigin } from "./origin";
import { getMaintenance, maintenanceGate } from "../maintenance";
import { createHealthHandler } from "../health";
import { countViews, flushTraffic, startTrafficFlush } from "../traffic";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  // Fails fast rather than booting with a forgeable admin-session secret.
  assertProductionSecrets();

  const app = express();
  const server = createServer(app);
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(requireCloudflareOrigin());
  // Per-client only: static responses come from memory and are cached at the
  // edge, so a global ceiling here would just lock out real visitors during a
  // flood without protecting anything scarce.
  app.use(createRateLimiter(STATIC_RATE_LIMIT));
  app.use(createSecurityHeaders());
  app.use(express.json({ limit: "256kb" }));
  // Maintenance mode (switched from the admin dashboard): visitors see a "back soon" page,
  // while /admin, /hq and the dashboards' APIs keep working.
  app.use(maintenanceGate());
  // tRPC API — the stricter limiter runs before the adapter so a shed request
  // never allocates a context or borrows a database connection.
  app.use(
    "/api/trpc",
    createRateLimiter(API_RATE_LIMIT),
    createExpressMiddleware({
      router: appRouter,
      createContext,
      // One HTTP request counts once in the limiter above, whatever it carries. Without a
      // cap a single request could smuggle in thousands of calls and drain the database pool.
      maxBatchSize: MAX_API_BATCH,
    })
  );
  // Read-only company numbers for the AI agents team (GitHub OIDC only; see agentsFacts.ts).
  app.get("/api/agents/facts", createRateLimiter(API_RATE_LIMIT), createAgentsFactsHandler());
  app.get("/api/health", createRateLimiter(API_RATE_LIMIT), createHealthHandler());
  // Visitor totals, counted as the page is served (see traffic.ts).
  app.use(countViews());
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  // Node's defaults let a client hold a socket open indefinitely while dribbling
  // out a request, so a few hundred idle connections can exhaust the pool
  // without ever sending a complete request (slowloris). These caps put a
  // ceiling on how long any one socket can occupy a slot.
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 15_000;

  startTrafficFlush();
  // Know the maintenance flag before the first visitor asks for a page.
  void getMaintenance();

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });

  // Railway sends SIGTERM before replacing the container on each deploy. Without
  // this the process dies mid-request and those visitors see a failure; draining
  // first lets in-flight bookings finish writing.
  const shutdown = (signal: string) => {
    console.log(`[Server] ${signal} received, draining connections`);
    server.close(() => {
      void flushTraffic().finally(() => process.exit(0));
    });
    server.closeIdleConnections();
    setTimeout(() => {
      console.warn("[Server] Forcing exit after drain timeout");
      process.exit(0);
    }, 10_000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

startServer().catch(console.error);
