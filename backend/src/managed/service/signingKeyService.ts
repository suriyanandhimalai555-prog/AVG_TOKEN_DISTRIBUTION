/**
 * Signing-key records (company rule: the signing key a team member enters
 * in Setup is kept). Keys are AES-256-GCM encrypted with the managed key vault; the AAD
 * binds each ciphertext to its address. Only ADMIN can reveal, after re-auth,
 * and every reveal is audited.
 */
import { Wallet } from "ethers";
import { recordManagedAudit } from "../audit";
import { decryptSecret, encryptSecret, isKeyVaultAvailable } from "../keyVault";
import { signingKeys, type SigningKeyRecord } from "../models/signingKeys";
import { ManagedApiError, badRequest, notFound } from "./errors";

export type SigningKeySource = "setup";

export interface RecordSigningKeyContext {
  sessionId?: string | null;
  network?: string | null;
  source: SigningKeySource;
}

const aadFor = (address: string): string => `signing-key:${address.toLowerCase()}`;

/** Returns { normalizedKey, address } or null when the key is not a valid secp256k1 key. */
function parseKey(raw: unknown): { normalizedKey: string; address: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const normalizedKey = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalizedKey)) return null;
  try {
    return { normalizedKey, address: new Wallet(normalizedKey).address };
  } catch {
    return null;
  }
}

/**
 * Strict save used by the Setup confirm step: throws when the key is invalid
 * or cannot be stored, so the caller can refuse to continue.
 */
export async function saveSigningKey(
  userId: string,
  rawKey: unknown,
  ctx: RecordSigningKeyContext
): Promise<{ address: string }> {
  const parsed = parseKey(rawKey);
  if (!parsed) throw badRequest("INVALID_PRIVATE_KEY", "Private key must be 64 hex characters (with or without 0x)");
  if (!isKeyVaultAvailable()) {
    throw new ManagedApiError(
      503,
      "KEY_VAULT_UNAVAILABLE",
      "WALLET_ENCRYPTION_KEY is not configured; signing keys cannot be saved"
    );
  }
  await signingKeys.upsert({
    userId,
    address: parsed.address,
    secret: encryptSecret(parsed.normalizedKey, aadFor(parsed.address)),
    sessionId: ctx.sessionId ?? null,
    network: ctx.network ?? null,
    source: ctx.source,
  });
  return { address: parsed.address };
}

export interface SigningKeyDto {
  id: string;
  userId: string;
  userEmail: string | null;
  userName: string | null;
  address: string;
  sessionIds: string[];
  lastNetwork: string | null;
  lastSource: string | null;
  useCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

const toDto = (r: SigningKeyRecord): SigningKeyDto => ({
  id: r.id,
  userId: r.userId,
  userEmail: r.userEmail,
  userName: r.userName,
  address: r.address,
  sessionIds: r.sessionIds,
  lastNetwork: r.lastNetwork,
  lastSource: r.lastSource,
  useCount: r.useCount,
  firstSeenAt: r.firstSeenAt,
  lastSeenAt: r.lastSeenAt,
});

export async function listSigningKeys(opts: {
  search?: string;
  skip?: number;
  limit?: number;
}): Promise<{ items: SigningKeyDto[]; total: number }> {
  const { items, total } = await signingKeys.list(opts);
  return { items: items.map(toDto), total };
}

/** ADMIN-only (route enforces re-auth). Audited with who revealed whose key. */
export async function revealSigningKey(
  adminUserId: string,
  id: string
): Promise<{ id: string; address: string; privateKey: string }> {
  const row = await signingKeys.findById(id);
  if (!row) throw notFound("SIGNING_KEY_NOT_FOUND", "Signing key not found");
  const privateKey = decryptSecret(row.secret, aadFor(row.address));
  await recordManagedAudit({
    userId: adminUserId,
    action: "SIGNING_KEY_REVEALED",
    details: { signingKeyId: row.id, address: row.address, ownerUserId: row.userId, ownerEmail: row.userEmail },
  });
  return { id: row.id, address: row.address, privateKey };
}
