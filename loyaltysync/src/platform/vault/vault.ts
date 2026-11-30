// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * SecretVault: where credentials, sessions and OAuth tokens live. Callers hold only an opaque reference.
 * Implementations: LocalEnvelopeVault (default, free), HashiCorpVault (optional, free self-hosted). Azure Key Vault
 * and AWS Secrets Manager are documented adapters (docs/sync-platform.md) and are not built.
 * Nothing that reads a secret may pass it to a model, a log or an API response.
 */
export interface SecretRef {
  /** opaque: "local:<id>" or "hcv:<path>" */
  ref: string;
}

export interface SecretVault {
  readonly kind: string;
  put(tenantId: string, purpose: string, value: string): Promise<SecretRef>;
  get(tenantId: string, ref: SecretRef): Promise<string>;
  /** replaces the value behind the same reference (token rotation) */
  rotate(tenantId: string, ref: SecretRef, value: string): Promise<void>;
  delete(tenantId: string, ref: SecretRef): Promise<void>;
}

export const SECRET_VAULT = Symbol('SECRET_VAULT');
