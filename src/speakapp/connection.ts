import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { APP_NAME } from '../brand';
import type {
  OAuthClientInformationContext,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from '@modelcontextprotocol/client';
import { readSecretJson, SECRET_ACCOUNTS, updateSecretJson } from '../secrets/vault';

const StoredObject = z.record(z.string(), z.unknown());
const SpeakAppCredentialSchema = z.object({
  tokens: StoredObject.optional(),
  clientInformation: StoredObject.optional(),
  verifier: z.string().max(512).optional(),
  state: z.string().max(512).optional(),
  discovery: StoredObject.optional(),
  connectedAt: z.string().datetime().optional(),
}).strict();

type Stored = z.infer<typeof SpeakAppCredentialSchema>;

async function readStored(): Promise<Stored> {
  const parsed = SpeakAppCredentialSchema.safeParse(await readSecretJson(SECRET_ACCOUNTS.speakAppCredentials));
  return parsed.success ? parsed.data : {};
}

async function changeStored(change: (stored: Stored) => Stored): Promise<void> {
  await updateSecretJson(SECRET_ACCOUNTS.speakAppCredentials, (raw) => {
    const parsed = SpeakAppCredentialSchema.safeParse(raw);
    return change(parsed.success ? parsed.data : {});
  });
}

export interface SpeakAppConnectionStatus { connected: boolean; connectedAt: Date | null; }

export async function speakAppConnectionStatus(): Promise<SpeakAppConnectionStatus> {
  const stored = await readStored();
  const access = stored.tokens?.access_token;
  const at = stored.connectedAt ? new Date(stored.connectedAt) : null;
  return { connected: typeof access === 'string' && access.length > 0, connectedAt: at && !Number.isNaN(at.getTime()) ? at : null };
}

export async function forgetSpeakAppConnection(): Promise<void> {
  await updateSecretJson(SECRET_ACCOUNTS.speakAppCredentials, () => ({}));
}

export class SpeakAppOAuthProvider implements OAuthClientProvider {
  authorizationUrl: URL | null = null;

  constructor(readonly redirectUrl: string) {}

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: APP_NAME,
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  async state(): Promise<string> {
    const state = randomBytes(32).toString('base64url');
    await changeStored((stored) => ({ ...stored, state }));
    return state;
  }

  async expectedState(): Promise<string | null> { return (await readStored()).state ?? null; }
  async clientInformation(_ctx?: OAuthClientInformationContext): Promise<StoredOAuthClientInformation | undefined> {
    return (await readStored()).clientInformation as StoredOAuthClientInformation | undefined;
  }
  async saveClientInformation(value: StoredOAuthClientInformation): Promise<void> {
    await changeStored((stored) => ({ ...stored, clientInformation: value as unknown as Record<string, unknown> }));
  }
  async tokens(_ctx?: OAuthClientInformationContext): Promise<StoredOAuthTokens | undefined> {
    return (await readStored()).tokens as StoredOAuthTokens | undefined;
  }
  async saveTokens(value: StoredOAuthTokens): Promise<void> {
    await changeStored((stored) => ({ ...stored, tokens: value as unknown as Record<string, unknown>, connectedAt: new Date().toISOString() }));
  }
  redirectToAuthorization(url: URL): void { this.authorizationUrl = url; }
  async saveCodeVerifier(verifier: string): Promise<void> { await changeStored((stored) => ({ ...stored, verifier })); }
  async codeVerifier(): Promise<string> {
    const verifier = (await readStored()).verifier;
    if (!verifier) throw new Error('SpeakApp authorization verifier is missing');
    return verifier;
  }
  async saveDiscoveryState(discovery: OAuthDiscoveryState): Promise<void> {
    await changeStored((stored) => ({ ...stored, discovery: discovery as unknown as Record<string, unknown> }));
  }
  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    return (await readStored()).discovery as OAuthDiscoveryState | undefined;
  }
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    if (scope === 'all') return forgetSpeakAppConnection();
    await changeStored((stored) => {
      const next = { ...stored };
      if (scope === 'client') delete next.clientInformation;
      if (scope === 'tokens') { delete next.tokens; delete next.connectedAt; }
      if (scope === 'verifier') { delete next.verifier; delete next.state; }
      if (scope === 'discovery') delete next.discovery;
      return next;
    });
  }
}
