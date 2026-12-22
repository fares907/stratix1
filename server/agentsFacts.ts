import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import {
  getBookingStats,
  getContactLeadStats,
  getInvoiceStats,
  getLedgerStats,
  listBookings,
  listContactLeads,
} from "./db";
import { getTrafficStats } from "./traffic";

// Read-only company numbers for the AI agents team (agents/): the finance,
// projects and analytics agents report on these in the daily meetings.
//
// The agents workflow asks GitHub for an
// OIDC identity token addressed to this site, and this endpoint only answers a
// token that GitHub signed for the agents workflow running on main in this
// repository. Totals, plus the latest bookings and contact requests without
// any phone number, email or payment reference. Which agent may read which
// section (finance, bookings, contacts, stats) is enforced by the agents' own
// permissions in agents/config/team.yaml and the team page of the dashboard.

//
// The company clock on Supabase reads the same numbers every ten minutes, so
// the team hears about a new booking right away. It sends a random 256-bit key
// that lives only in Supabase Vault; the site knows nothing but its SHA-256,
// which is safe to publish because a random key that long cannot be guessed.

const CLOCK_KEY_SHA256 = "45eb98f164111be471c816b237182d85b7bc6e04e814405e1f57ae87965adc17";

export function isCompanyClock(key: string | undefined, expected = CLOCK_KEY_SHA256): boolean {
  if (!key || key.length > 200) return false;
  return timingSafeEqual(createHash("sha256").update(key).digest(), Buffer.from(expected, "hex"));
}

const ISSUER = "https://token.actions.githubusercontent.com";
export const AGENTS_AUDIENCE = "stratix-site";
const REPOSITORY = "fares907/stratix1";
const WORKFLOW = `${REPOSITORY}/.github/workflows/agents.yml@refs/heads/main`;

type Verify = (token: string) => Promise<JWTPayload>;

const githubJwks = createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks`));
const verifyGithubToken: Verify = async token =>
  (await jwtVerify(token, githubJwks, { issuer: ISSUER, audience: AGENTS_AUDIENCE })).payload;

export function isAgentsWorkflow(payload: JWTPayload): boolean {
  return payload.repository === REPOSITORY && payload.ref === "refs/heads/main" && payload.workflow_ref === WORKFLOW;
}

export async function collectAgentsFacts() {
  const [ledger, invoices, bookings, contacts, recentBookings, recentContacts, traffic] = await Promise.all([
    getLedgerStats(),
    getInvoiceStats(),
    getBookingStats(),
    getContactLeadStats(),
    listBookings({ limit: 20, offset: 0 }),
    listContactLeads({ limit: 20, offset: 0 }),
    // The newest and least essential section: without it the rest is still worth sending.
    getTrafficStats().catch(() => null),
  ]);
  return {
    ledger: { thisMonth: ledger.thisMonth, thisYear: ledger.thisYear, monthlyTrend: ledger.monthlyTrend },
    invoices,
    bookings,
    contacts,
    traffic,
    recentBookings: recentBookings.map(b => ({
      publicId: b.publicId,
      name: b.name,
      projectType: b.projectType,
      size: b.budget,
      status: b.status,
      stage: b.stage,
      paymentStatus: b.paymentStatus,
      amountDue: b.amountDue,
      currency: b.currency,
      details: b.details.slice(0, 300),
      createdAt: b.createdAt,
    })),
    recentContacts: recentContacts.map(c => ({
      topic: c.topic,
      status: c.status,
      note: (c.note ?? "").slice(0, 300),
      createdAt: c.createdAt,
    })),
  };
}

export function createAgentsFactsHandler(
  verify: Verify = verifyGithubToken,
  collect: typeof collectAgentsFacts = collectAgentsFacts,
  clockKeySha256 = CLOCK_KEY_SHA256,
): RequestHandler {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!isCompanyClock(req.get("x-clock-key"), clockKeySha256)) {
      const header = req.headers.authorization ?? "";
      const token = header.startsWith("Bearer ") ? header.slice(7) : "";
      if (!token) {
        res.status(401).json({ error: "missing token" });
        return;
      }
      let payload: JWTPayload;
      try {
        payload = await verify(token);
      } catch {
        res.status(401).json({ error: "invalid token" });
        return;
      }
      if (!isAgentsWorkflow(payload)) {
        res.status(403).json({ error: "only the agents workflow on main" });
        return;
      }
    }
    try {
      res.json(await collect());
    } catch {
      res.status(503).json({ error: "database unavailable" });
    }
  };
}
