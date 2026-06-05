import type { SqlClient } from "./db.ts";

export async function getVaultSecret(
  client: SqlClient,
  name: string,
): Promise<string> {
  const { rows } = await client.query<{ decrypted_secret: string | null }>(
    `
      SELECT decrypted_secret
      FROM vault.decrypted_secrets
      WHERE name = $1
      LIMIT 1
    `,
    [name],
  );

  const secret = rows[0]?.decrypted_secret;
  if (!secret) {
    throw new Error(`Missing Vault secret: ${name}`);
  }

  return secret;
}

export async function getEnvOrVaultSecret(
  client: SqlClient,
  envKey: string,
  vaultName: string,
): Promise<string> {
  const envValue = Deno.env.get(envKey);
  if (envValue && envValue.length > 0) {
    return envValue;
  }

  return await getVaultSecret(client, vaultName);
}
