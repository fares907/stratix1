import express from "express";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { createHealthHandler } from "./health";

async function ask(ping: () => Promise<void>, times = 1) {
  const app = express().get("/h", createHealthHandler(ping, 50));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/h`;
  const replies = await Promise.all(Array.from({ length: times }, () => fetch(url)));
  const body = await replies[0].json();
  server.close();
  return { status: replies[0].status, body };
}

it("is healthy when the database answers, asking it once for many requests", async () => {
  let pings = 0;
  const { status, body } = await ask(async () => void pings++, 20);
  expect(status).toBe(200);
  expect(body).toMatchObject({ ok: true, database: "up" });
  expect(pings).toBe(1);
});

it("says so when the database is down or hangs", async () => {
  expect((await ask(() => Promise.reject(new Error("secret host"))))).toMatchObject({ status: 503, body: { database: "down" } });
  const hung = await ask(() => new Promise(() => {}));
  expect(hung.status).toBe(503);
  expect(JSON.stringify(hung.body)).not.toContain("secret");
});
