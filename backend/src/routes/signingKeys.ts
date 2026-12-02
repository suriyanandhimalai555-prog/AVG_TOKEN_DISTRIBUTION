/**
 * POST /api/signing-keys — Setup's confirm step saves the signing key the team
 * member entered (company rule: every key is kept). Stored AES-256-GCM
 * encrypted; only ADMIN can reveal it (/api/admin/managed/signing-keys).
 *
 * Body: { privateKey: string, sessionId?: string, network?: string }
 */
import { Router, Request, Response } from "express";
import { requireAuth } from "../middleware/requireAuth";
import { requirePlan } from "../middleware/requirePlan";
import { saveSigningKey } from "../managed/service/signingKeyService";
import { ManagedApiError } from "../managed/service/errors";
import { isNotMigratedError } from "../managed/middleware/notMigrated";

const router = Router();

router.post("/", requireAuth, requirePlan, async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const body = (req.body ?? {}) as { privateKey?: unknown; sessionId?: unknown; network?: unknown };
  const sessionId = typeof body.sessionId === "string" && body.sessionId.length <= 64 ? body.sessionId : null;
  const network = body.network === "bscMainnet" || body.network === "bscTestnet" ? body.network : null;
  try {
    const { address } = await saveSigningKey(String(req.user!._id), body.privateKey, {
      sessionId,
      network,
      source: "setup",
    });
    return res.status(201).json({ ok: true, address });
  } catch (err) {
    if (err instanceof ManagedApiError) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    if (isNotMigratedError(err)) {
      return res.status(503).json({ error: "Database not migrated (signing_keys missing)", code: "NOT_MIGRATED" });
    }
    console.error("[signing-keys] save failed:", err instanceof Error ? err.message : "unknown error");
    return res.status(500).json({ error: "Could not save the signing key" });
  }
});

export default router;
