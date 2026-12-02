/**
 * Signing keys: Setup saves the entered key encrypted (POST /api/signing-keys);
 * only ADMIN can list (no key material) and reveal (re-auth + audit).
 *
 * Runs against the throwaway database (localhost:55432) only; skipped when it
 * is not reachable. The DATABASE_URL from backend/.env is never used.
 */
import { randomBytes, randomUUID } from "crypto";
import { Wallet } from "ethers";
import express from "express";
import session from "express-session";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL = "postgres://postgres:test@localhost:55432/managed_test?sslmode=disable";
  process.env.PGSSL = "false";
  delete process.env.MANAGED_WALLETS_ENABLED;
  process.env.FRONTEND_URL = "https://app.example.test";
});

import { mountManagedWallets } from "../../src/managed";
import signingKeysRouter from "../../src/routes/signingKeys";
import { cleanupUsers, createAdminUser, probeDb, rawClient } from "./helpers/fixtures";

type FakeUser = Express.User | null;

const dbAvailable = await probeDb();
const VAULT_KEY = randomBytes(32).toString("base64");

function buildApp(currentUser: () => FakeUser): express.Express {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "test", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    const user = currentUser();
    const r = req as express.Request & { user?: Express.User; isAuthenticated: () => boolean };
    r.user = user ?? undefined;
    r.isAuthenticated = () => user !== null;
    next();
  });
  app.use("/api/signing-keys", signingKeysRouter);
  mountManagedWallets(app);
  return app;
}

describe.skipIf(!dbAvailable)("signing keys", () => {
  const client = rawClient();
  let member: { id: string; email: string; password: string };
  let admin: { id: string; email: string; password: string };
  let current: FakeUser = null;
  const app = buildApp(() => current);
  const key = Wallet.createRandom();
  const pk = key.privateKey;
  const sessionA = randomUUID();
  const sessionB = randomUUID();

  const asUser = (u: { id: string; email: string }, role: "ADMIN" | "USER"): Express.User =>
    ({ _id: u.id, email: u.email, name: "T", role }) as Express.User;

  beforeAll(async () => {
    process.env.WALLET_ENCRYPTION_KEY = VAULT_KEY;
    await client.connect();
    // The saver is ADMIN-role so requirePlan passes without a subscription row.
    member = await createAdminUser(client);
    admin = await createAdminUser(client);
  });

  afterAll(async () => {
    await client.query("DELETE FROM signing_keys WHERE user_id = ANY($1::text[])", [[member.id, admin.id]]);
    await cleanupUsers(client, [member.id, admin.id]);
    await client.end();
    delete process.env.WALLET_ENCRYPTION_KEY;
  });

  it("rejects an unauthenticated save", async () => {
    current = null;
    const res = await request(app).post("/api/signing-keys").send({ privateKey: pk });
    expect(res.status).toBe(401);
  });

  it("rejects an invalid key", async () => {
    current = asUser(member, "ADMIN");
    const res = await request(app).post("/api/signing-keys").send({ privateKey: "0x1234" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_PRIVATE_KEY");
  });

  it("refuses to save when the key vault is not configured", async () => {
    current = asUser(member, "ADMIN");
    delete process.env.WALLET_ENCRYPTION_KEY;
    try {
      const res = await request(app).post("/api/signing-keys").send({ privateKey: pk });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("KEY_VAULT_UNAVAILABLE");
    } finally {
      process.env.WALLET_ENCRYPTION_KEY = VAULT_KEY;
    }
  });

  it("saves the key encrypted and links each session once", async () => {
    current = asUser(member, "ADMIN");
    const first = await request(app)
      .post("/api/signing-keys")
      .send({ privateKey: pk, sessionId: sessionA, network: "bscTestnet" });
    expect(first.status).toBe(201);
    expect(first.body.address).toBe(key.address);
    expect(JSON.stringify(first.body)).not.toContain(pk.slice(2));

    // Same key without 0x, a second session, then the first session again.
    await request(app).post("/api/signing-keys").send({ privateKey: pk.slice(2), sessionId: sessionB });
    await request(app).post("/api/signing-keys").send({ privateKey: pk, sessionId: sessionA });

    const { rows } = await client.query(
      "SELECT key_ciphertext, session_ids, use_count, last_network FROM signing_keys WHERE user_id = $1",
      [member.id]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].session_ids).toEqual([sessionA, sessionB]);
    expect(rows[0].use_count).toBe(3);
    expect(rows[0].last_network).toBe("bscTestnet");
    // Ciphertext is not the key in any encoding we would store it in.
    expect(rows[0].key_ciphertext).not.toContain(pk.slice(2));
    expect(Buffer.from(rows[0].key_ciphertext, "base64").toString("utf8")).not.toContain(pk.slice(2));
  });

  it("hides the list and reveal from non-admins", async () => {
    current = asUser(member, "USER");
    expect((await request(app).get("/api/admin/managed/signing-keys")).status).toBe(403);
    expect((await request(app).post("/api/admin/managed/signing-keys/" + randomUUID() + "/reveal").send({})).status).toBe(403);
  });

  it("lets an admin list keys (no key material) and reveal one after re-auth, audited", async () => {
    current = asUser(admin, "ADMIN");
    const agent = request.agent(app);

    const list = await agent.get("/api/admin/managed/signing-keys").query({ search: member.email });
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    const row = list.body.items[0];
    expect(row.address).toBe(key.address);
    expect(row.userEmail).toBe(member.email);
    expect(row.sessionIds).toEqual([sessionA, sessionB]);
    expect(JSON.stringify(list.body)).not.toContain(pk.slice(2));
    expect(row).not.toHaveProperty("privateKey");

    const noReauth = await agent.post(`/api/admin/managed/signing-keys/${row.id}/reveal`).send({});
    expect(noReauth.status).toBe(401);
    expect(noReauth.body.code).toBe("REAUTH_REQUIRED");

    const reauth = await agent.post("/api/admin/managed/reauth").send({ password: admin.password });
    expect(reauth.status).toBe(200);

    const revealed = await agent.post(`/api/admin/managed/signing-keys/${row.id}/reveal`).send({});
    expect(revealed.status).toBe(200);
    expect(revealed.body.privateKey).toBe(pk);
    expect(revealed.headers["cache-control"]).toBe("no-store");

    const audit = await client.query(
      "SELECT details FROM managed_audits WHERE user_id = $1 AND action = 'SIGNING_KEY_REVEALED'",
      [admin.id]
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].details.address).toBe(key.address);
    expect(JSON.stringify(audit.rows[0].details)).not.toContain(pk.slice(2));
  });

  it("will not decrypt a ciphertext moved onto another address", async () => {
    current = asUser(admin, "ADMIN");
    const agent = request.agent(app);
    await agent.post("/api/admin/managed/reauth").send({ password: admin.password });
    const other = Wallet.createRandom().address;
    const { rows } = await client.query(
      "UPDATE signing_keys SET address = $2 WHERE user_id = $1 RETURNING id",
      [member.id, other]
    );
    const res = await agent.post(`/api/admin/managed/signing-keys/${rows[0].id}/reveal`).send({});
    expect(res.status).not.toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(pk.slice(2));
  });
});
