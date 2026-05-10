import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { query } from "../db/pool.js";

const SUDO_PASSWORD_KIND = "sudo_password";

export interface ServerSecretStatus {
  sshTarget: string;
  sudoPasswordConfigured: boolean;
  updatedAt?: string | null;
}

export async function saveSudoPasswordSecret(input: { userId: string; sshTarget: string; password: string }) {
  assertSecretStoreConfigured();
  await ensureServerSecretsTable();
  const encrypted = encryptSecret(input.password);
  const result = await query<{ id: string; updated_at: Date }>(
    `INSERT INTO server_secrets(user_id, ssh_target, kind, encrypted_value, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (user_id, ssh_target, kind)
     DO UPDATE SET encrypted_value = EXCLUDED.encrypted_value, updated_at = now()
     RETURNING id, updated_at`,
    [input.userId, normalizeSshTarget(input.sshTarget), SUDO_PASSWORD_KIND, encrypted]
  );
  return {
    ok: true,
    id: result.rows[0]?.id,
    sshTarget: normalizeSshTarget(input.sshTarget),
    sudoPasswordConfigured: true,
    updatedAt: result.rows[0]?.updated_at?.toISOString?.() ?? null
  };
}

export async function deleteSudoPasswordSecret(input: { userId: string; sshTarget: string }) {
  await ensureServerSecretsTable();
  await query(`DELETE FROM server_secrets WHERE user_id = $1 AND ssh_target = $2 AND kind = $3`, [input.userId, normalizeSshTarget(input.sshTarget), SUDO_PASSWORD_KIND]);
  return { ok: true, sshTarget: normalizeSshTarget(input.sshTarget), sudoPasswordConfigured: false };
}

export async function getSudoPasswordSecret(input: { userId: string; sshTarget: string }) {
  if (!serverSecretStoreConfigured()) return null;
  await ensureServerSecretsTable();
  const result = await query<{ encrypted_value: string }>(
    `SELECT encrypted_value FROM server_secrets WHERE user_id = $1 AND ssh_target = $2 AND kind = $3`,
    [input.userId, normalizeSshTarget(input.sshTarget), SUDO_PASSWORD_KIND]
  ).catch(() => ({ rows: [] }));
  const encrypted = result.rows[0]?.encrypted_value;
  return encrypted ? decryptSecret(encrypted) : null;
}

export async function getServerSecretStatus(input: { userId: string; sshTarget: string }): Promise<ServerSecretStatus> {
  await ensureServerSecretsTable();
  const result = await query<{ updated_at: Date }>(
    `SELECT updated_at FROM server_secrets WHERE user_id = $1 AND ssh_target = $2 AND kind = $3`,
    [input.userId, normalizeSshTarget(input.sshTarget), SUDO_PASSWORD_KIND]
  ).catch(() => ({ rows: [] }));
  return {
    sshTarget: normalizeSshTarget(input.sshTarget),
    sudoPasswordConfigured: Boolean(result.rows[0]),
    updatedAt: result.rows[0]?.updated_at?.toISOString?.() ?? null
  };
}

function normalizeSshTarget(value: string) {
  const clean = value.trim().replace(/^ssh\s+/, "").replace(/\s+$/, "");
  return clean.replace(/:22$/, "");
}

let ensured = false;

async function ensureServerSecretsTable() {
  if (ensured) return;
  await query(`
    CREATE TABLE IF NOT EXISTS server_secrets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid REFERENCES users(id),
      ssh_target text NOT NULL,
      kind text NOT NULL,
      encrypted_value text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(user_id, ssh_target, kind)
    )
  `);
  ensured = true;
}

function encryptSecret(secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
}

function decryptSecret(value: string) {
  try {
    const [version, ivText, tagText, ciphertextText] = value.split(":");
    if (version !== "v1" || !ivText || !tagText || !ciphertextText) return null;
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivText, "base64"));
    decipher.setAuthTag(Buffer.from(tagText, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function encryptionKey() {
  const material = secretMaterial();
  return createHash("sha256").update(material).digest();
}

export function serverSecretStoreConfigured() {
  return Boolean(secretMaterial());
}

function assertSecretStoreConfigured() {
  if (!serverSecretStoreConfigured()) {
    throw new Error("Server secret store is not configured. Set AUDIT_SECRET_SALT or LOCAL_AUTH_TOKEN before saving secrets.");
  }
}

function secretMaterial() {
  return process.env.AUDIT_SECRET_SALT || process.env.LOCAL_AUTH_TOKEN || "";
}
