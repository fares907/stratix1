import { createExpressMiddleware } from "@trpc/server/adapters/express";
import express from "express";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { createContext } from "./_core/context";
import { MAX_API_BATCH } from "./_core/rateLimit";
import { appRouter } from "./routers";

it("refuses a request that smuggles in more calls than the rate limiter can see", async () => {
  const app = express().use("/t", createExpressMiddleware({ router: appRouter, createContext, maxBatchSize: MAX_API_BATCH }));
  const server = app.listen(0);
  const call = (n: number) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/t/${Array(n).fill("adminAuth.loginOptions").join(",")}?batch=1`);
  const [allowed, refused] = await Promise.all([call(MAX_API_BATCH), call(MAX_API_BATCH + 1)]);
  server.close();
  expect(allowed.status).toBe(200);
  expect(refused.status).toBe(400);
});
