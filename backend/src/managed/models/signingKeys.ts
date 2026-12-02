/**
 * signing_keys (migration 0009): encrypted signing private keys entered by
 * team members. The plaintext never touches this module; callers pass the
 * EncryptedSecret produced by keyVault.encryptSecret.
 */
import type { EncryptedSecret } from "../keyVault";
import { clampLimit, clampSkip, escapeLike, isoFromRow, requirePool } from "./common";

export interface SigningKeyRecord {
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

export interface UpsertSigningKeyInput {
  userId: string;
  address: string;
  secret: EncryptedSecret;
  sessionId: string | null;
  network: string | null;
  source: string;
}

const SELECT = `
  sk.id, sk.user_id, u.email AS user_email, u.name AS user_name, sk.address,
  sk.session_ids, sk.last_network, sk.last_source, sk.use_count,
  sk.first_seen_at, sk.last_seen_at
`;

function mapRow(row: any): SigningKeyRecord {
  return {
    id: row.id,
    userId: row.user_id,
    userEmail: row.user_email ?? null,
    userName: row.user_name ?? null,
    address: row.address,
    sessionIds: Array.isArray(row.session_ids) ? row.session_ids : [],
    lastNetwork: row.last_network ?? null,
    lastSource: row.last_source ?? null,
    useCount: Number(row.use_count ?? 0),
    firstSeenAt: isoFromRow(row.first_seen_at),
    lastSeenAt: isoFromRow(row.last_seen_at),
  };
}

export const signingKeys = {
  /**
   * Insert, or on a repeat (same user + address) bump use_count/last_seen and
   * append the session id. The ciphertext is refreshed too, so a key-vault
   * rotation re-encrypts keys as they are used.
   */
  async upsert(input: UpsertSigningKeyInput): Promise<void> {
    await requirePool().query(
      `
        INSERT INTO signing_keys
          (user_id, address, key_ciphertext, key_iv, key_tag, key_version,
           session_ids, last_network, last_source)
        VALUES ($1, $2, $3, $4, $5, $6,
                CASE WHEN $7::text IS NULL THEN '{}'::text[] ELSE ARRAY[$7::text] END,
                $8, $9)
        ON CONFLICT (user_id, address) DO UPDATE SET
          key_ciphertext = EXCLUDED.key_ciphertext,
          key_iv         = EXCLUDED.key_iv,
          key_tag        = EXCLUDED.key_tag,
          key_version    = EXCLUDED.key_version,
          session_ids    = CASE
                             WHEN $7::text IS NULL OR $7::text = ANY(signing_keys.session_ids)
                               THEN signing_keys.session_ids
                             ELSE array_append(signing_keys.session_ids, $7::text)
                           END,
          last_network   = COALESCE(EXCLUDED.last_network, signing_keys.last_network),
          last_source    = EXCLUDED.last_source,
          use_count      = signing_keys.use_count + 1,
          last_seen_at   = NOW()
      `,
      [
        input.userId,
        input.address,
        input.secret.ciphertext,
        input.secret.iv,
        input.secret.tag,
        input.secret.keyVersion,
        input.sessionId,
        input.network,
        input.source,
      ]
    );
  },

  async list(opts: { search?: string; skip?: number; limit?: number }): Promise<{
    items: SigningKeyRecord[];
    total: number;
  }> {
    const pool = requirePool();
    const values: unknown[] = [];
    let where = "";
    if (opts.search && opts.search.trim()) {
      values.push(`%${escapeLike(opts.search.trim())}%`);
      // Address, member email/name, or a full/partial session id.
      where = `WHERE sk.address ILIKE $1 OR u.email ILIKE $1 OR u.name ILIKE $1
               OR EXISTS (SELECT 1 FROM unnest(sk.session_ids) s WHERE s ILIKE $1)`;
    }
    const from = `FROM signing_keys sk LEFT JOIN users u ON u.id::text = sk.user_id`;

    const total = await pool.query(`SELECT COUNT(*)::int AS n ${from} ${where}`, values);
    const limit = clampLimit(opts.limit, 100);
    const skip = clampSkip(opts.skip);
    const rows = await pool.query(
      `SELECT ${SELECT} ${from} ${where}
       ORDER BY sk.last_seen_at DESC
       LIMIT ${limit} OFFSET ${skip}`,
      values
    );
    return { items: rows.rows.map(mapRow), total: Number(total.rows[0]?.n ?? 0) };
  },

  async findById(id: string): Promise<(SigningKeyRecord & { secret: EncryptedSecret }) | null> {
    const result = await requirePool().query(
      `SELECT ${SELECT}, sk.key_ciphertext, sk.key_iv, sk.key_tag, sk.key_version
       FROM signing_keys sk LEFT JOIN users u ON u.id::text = sk.user_id
       WHERE sk.id = $1 LIMIT 1`,
      [id]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      ...mapRow(row),
      secret: {
        ciphertext: row.key_ciphertext,
        iv: row.key_iv,
        tag: row.key_tag,
        keyVersion: Number(row.key_version),
      },
    };
  },
};
