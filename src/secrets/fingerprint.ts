import { createHash } from 'node:crypto';

/* What a secret's column holds once the secret is in the store (P0-3b). Pure. */

const PREFIX = 'fp:';

export function fingerprint(secret: string): string {
  return `${PREFIX}${createHash('sha256').update(secret).digest('hex')}`;
}

export function isFingerprint(value: string | null): boolean {
  return value !== null && value.startsWith(PREFIX);
}
