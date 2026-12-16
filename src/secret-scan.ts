// ADR 1011: what CI looks for before a commit can carry a credential. Pure:
// the script (`scripts/secret-scan.ts`) hands it the tracked files' text.
// A finding names the file, the line and the kind, never the value.

export interface SecretFinding {
  path: string;
  line: number;
  kind: string;
}

/** The shapes credentials take, by vendor. Ordered so the narrower shape names a match first. */
const PATTERNS: readonly { kind: string; re: RegExp }[] = [
  { kind: 'private key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { kind: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: 'OpenAI key', re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/ },
  { kind: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/ },
  { kind: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { kind: 'Telegram bot token', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/ },
  { kind: 'Discord webhook', re: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{50,}/ },
];

/** A line that says so is passed over: a test that needs a key-shaped string writes the marker beside it. */
const ALLOW_MARKER = 'secret-scan: allow';

/** Fewer different characters than this is a placeholder, not a key (`sk-ant-xxxxxxxx…`). */
const MIN_DISTINCT_CHARS = 10;
const PLACEHOLDER = /(.)\1{7,}|(secret){2,}|x{4,}|0{6,}|\*{4,}|abcdefgh|12345678|dummy|example|placeholder|fake|redacted|your[_-]/i;

function looksLikePlaceholder(value: string): boolean {
  return PLACEHOLDER.test(value) || new Set(value).size < MIN_DISTINCT_CHARS;
}

/** Every credential-shaped string in one file's text, a finding per line and kind. */
export function scanText(path: string, text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (line.includes(ALLOW_MARKER)) return;
    for (const { kind, re } of PATTERNS) {
      const global = new RegExp(re.source, 'g');
      const hit = [...line.matchAll(global)].some((m) => kind === 'private key' || !looksLikePlaceholder(m[0]));
      if (hit) {
        findings.push({ path, line: i + 1, kind });
        break;
      }
    }
  });
  return findings;
}

/** A tracked file that is a secret by its name: an environment file other than the example. */
export function secretFileName(path: string): boolean {
  const base = path.split('/').at(-1) ?? path;
  return (base === '.env' || base.startsWith('.env.')) && base !== '.env.example';
}
