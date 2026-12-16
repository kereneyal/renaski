import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/client';
import { z } from 'zod';
import { logger } from '../logger';
import { SecretStoreError } from '../secrets/store';
import { SpeakAppOAuthProvider } from './connection';
import {
  MAX_TRANSCRIPT_CHARS,
  normalizeRecordingPage,
  normalizeTranscriptChunk,
  SPEAKAPP_ENDPOINT,
  SPEAKAPP_TOOLS,
  TRANSCRIPT_CHUNK_CHARS,
  type RecordingPage,
} from './model';

const REQUEST_TIMEOUT_MS = 15_000;
const LIST_RATIONALE = 'List the user recordings so they can select one for local interview review.';
const RECORDING_RATIONALE = 'Open the recording the user explicitly selected for local interview review.';
const RECORDINGS_PER_PAGE = 20;

export class SpeakAppError extends Error {
  constructor(message: string, readonly code: 'auth' | 'schema' | 'network' | 'processing' | 'limit' | 'storage' | 'oauth') {
    super(message);
    this.name = 'SpeakAppError';
  }
}

interface Connected {
  client: Client;
  transport: StreamableHTTPClientTransport;
  tools: Tool[];
}

const clientOf = (): Client => new Client({ name: 'job-search-copilot', version: '1.0.0' });
const transportOf = (provider: SpeakAppOAuthProvider): StreamableHTTPClientTransport =>
  new StreamableHTTPClientTransport(new URL(SPEAKAPP_ENDPOINT), {
    authProvider: provider,
    onInsufficientScope: 'throw',
  });

function assertReadOnlyTools(tools: readonly Tool[]): void {
  const names = new Set(tools.map((tool) => tool.name));
  for (const allowed of SPEAKAPP_TOOLS) if (!names.has(allowed)) throw new SpeakAppError(`SpeakApp did not offer ${allowed}`, 'schema');
}

async function connected(provider: SpeakAppOAuthProvider): Promise<Connected> {
  const client = clientOf();
  const transport = transportOf(provider);
  try {
    await client.connect(transport);
    const { tools } = await client.listTools(undefined, { timeout: REQUEST_TIMEOUT_MS });
    assertReadOnlyTools(tools);
    // SpeakApp may add capabilities over time (for example workspace browsing).
    // Keep this integration read-only by retaining only the two tools it knows
    // how to call instead of rejecting the whole server when extras appear.
    return {
      client,
      transport,
      tools: tools.filter((tool) => (SPEAKAPP_TOOLS as readonly string[]).includes(tool.name)),
    };
  } catch (error) {
    await client.close().catch(() => undefined);
    if (error instanceof UnauthorizedError) throw new SpeakAppError('SpeakApp needs to be reconnected', 'auth');
    if (error instanceof SpeakAppError) throw error;
    throw new SpeakAppError('SpeakApp could not be reached', 'network');
  }
}

const AUTH_HOSTS = 'mcp.speakapp.com / auth.speakapp.com';

/**
 * Why authorization could not start, in words that say what to do. Pure. The
 * cause's own text is never shown: an OAuth library error can quote a server
 * reply, and the flash is not the place for it.
 */
export function authorizationStartFailure(error: unknown): SpeakAppError {
  if (error instanceof SpeakAppError) return error;
  if (error instanceof SecretStoreError) {
    return new SpeakAppError('SpeakApp authorization could not start: the sign-in state could not be saved in this computer\'s secret store (the Keychain on a Mac). No access was granted. Try again; if it repeats, unlock the login Keychain and look for "Renaski" items it refuses.', 'storage');
  }
  if (error instanceof UnauthorizedError) {
    return new SpeakAppError('SpeakApp authorization could not start: SpeakApp asked for sign-in but gave no sign-in page. Try again later.', 'auth');
  }
  if (error instanceof TypeError || (error instanceof Error && /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|timed out|aborted/i.test(error.message))) {
    return new SpeakAppError(`SpeakApp authorization could not start: SpeakApp (${AUTH_HOSTS}) could not be reached. Check the internet connection and try again.`, 'network');
  }
  return new SpeakAppError('SpeakApp authorization could not start: SpeakApp\'s sign-in server refused the request (discovery or client registration). Try again; the dashboard log has the details.', 'oauth');
}

export async function beginSpeakAppAuthorization(callbackUrl: string): Promise<URL | null> {
  const provider = new SpeakAppOAuthProvider(callbackUrl);
  const client = clientOf();
  try {
    await client.connect(transportOf(provider));
    return null;
  } catch (error) {
    if (error instanceof UnauthorizedError && provider.authorizationUrl) return provider.authorizationUrl;
    const failure = authorizationStartFailure(error);
    logger.warn({ reason: failure.code, cause: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 300) : typeof error }, 'speakapp: authorization could not start');
    throw failure;
  } finally {
    await client.close().catch(() => undefined);
  }
}

export async function finishSpeakAppAuthorization(callbackUrl: string, params: URLSearchParams): Promise<void> {
  const provider = new SpeakAppOAuthProvider(callbackUrl);
  const expected = await provider.expectedState();
  if (!expected || params.get('state') !== expected) throw new SpeakAppError('SpeakApp authorization state did not match', 'auth');
  const transport = transportOf(provider);
  await transport.finishAuth(params);
  const session = await connected(provider);
  await session.client.close();
}

const propertiesOf = (tool: Tool): Record<string, unknown> => {
  const schema = tool.inputSchema;
  return schema && typeof schema === 'object' && 'properties' in schema && schema.properties && typeof schema.properties === 'object'
    ? schema.properties as Record<string, unknown> : {};
};

const supportedName = (properties: Record<string, unknown>, names: readonly string[]): string | null =>
  names.find((name) => Object.hasOwn(properties, name)) ?? null;

function argumentsForList(tool: Tool, cursor: string | null): Record<string, unknown> {
  const properties = propertiesOf(tool);
  const args: Record<string, unknown> = {};
  const rationaleName = supportedName(properties, ['rationale']);
  if (rationaleName) args[rationaleName] = LIST_RATIONALE;
  const pageName = supportedName(properties, ['page']);
  if (pageName) {
    const page = cursor === null ? 1 : Number.parseInt(cursor, 10);
    args[pageName] = Number.isSafeInteger(page) && page > 0 ? page : 1;
    const pageSizeName = supportedName(properties, ['pageSize', 'page_size']);
    if (pageSizeName) args[pageSizeName] = RECORDINGS_PER_PAGE;
    return args;
  }
  if (!cursor) return args;
  const name = supportedName(properties, ['cursor', 'pageToken', 'page_token']);
  if (name) args[name] = cursor;
  return args;
}

function argumentsForRecording(tool: Tool, id: string, offset: number): Record<string, unknown> {
  const properties = propertiesOf(tool);
  const idName = supportedName(properties, ['id', 'recordingId', 'recording_id', 'uuid']);
  if (!idName) throw new SpeakAppError('SpeakApp recording identifier schema is unknown', 'schema');
  const args: Record<string, unknown> = { [idName]: id };
  const rationaleName = supportedName(properties, ['rationale']);
  if (rationaleName) args[rationaleName] = RECORDING_RATIONALE;
  const offsetName = supportedName(properties, ['offset', 'start']);
  const lengthName = supportedName(properties, ['maxLength', 'max_length', 'length', 'limit']);
  if (offsetName) args[offsetName] = offset;
  if (lengthName) args[lengthName] = TRANSCRIPT_CHUNK_CHARS;
  return args;
}

function payloadOf(result: CallToolResult): unknown {
  if (result.isError) throw new SpeakAppError('SpeakApp returned an error', 'network');
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content.filter((item) => item.type === 'text').map((item) => item.text).join('');
  if (!text) throw new SpeakAppError('SpeakApp returned no readable data', 'schema');
  try { return JSON.parse(text) as unknown; } catch { return text; }
}

export async function listSpeakAppRecordings(callbackUrl: string, cursor: string | null = null): Promise<RecordingPage> {
  const session = await connected(new SpeakAppOAuthProvider(callbackUrl));
  try {
    const tool = session.tools.find((candidate) => candidate.name === 'list_recordings');
    if (!tool) throw new SpeakAppError('SpeakApp recording list is unavailable', 'schema');
    const result = await session.client.callTool({ name: tool.name, arguments: argumentsForList(tool, cursor) }, { timeout: REQUEST_TIMEOUT_MS });
    const currentPage = cursor === null ? 1 : Number.parseInt(cursor, 10);
    const nextPage = Number.isSafeInteger(currentPage) && currentPage > 0 ? String(currentPage + 1) : '2';
    return normalizeRecordingPage(payloadOf(result), nextPage);
  } finally { await session.client.close(); }
}

export async function getSpeakAppTranscript(callbackUrl: string, recordingId: string): Promise<string> {
  const id = z.string().min(1).max(500).parse(recordingId);
  const session = await connected(new SpeakAppOAuthProvider(callbackUrl));
  try {
    const tool = session.tools.find((candidate) => candidate.name === 'get_recording');
    if (!tool) throw new SpeakAppError('SpeakApp transcript reader is unavailable', 'schema');
    let output = '';
    let offset = 0;
    for (let calls = 0; calls < Math.ceil(MAX_TRANSCRIPT_CHARS / TRANSCRIPT_CHUNK_CHARS) + 1; calls += 1) {
      const result = await session.client.callTool({ name: tool.name, arguments: argumentsForRecording(tool, id, offset) }, { timeout: REQUEST_TIMEOUT_MS });
      const chunk = normalizeTranscriptChunk(payloadOf(result), offset);
      if (!chunk.text && !chunk.complete) throw new SpeakAppError('SpeakApp transcript stopped before it was complete', 'schema');
      if (output.length + chunk.text.length > MAX_TRANSCRIPT_CHARS) throw new SpeakAppError('SpeakApp transcript is too long for local review', 'limit');
      output += chunk.text;
      if (chunk.complete) return output;
      if (chunk.nextOffset === null || chunk.nextOffset <= offset) throw new SpeakAppError('SpeakApp transcript pagination did not advance', 'schema');
      offset = chunk.nextOffset;
    }
    throw new SpeakAppError('SpeakApp transcript is too long for local review', 'limit');
  } finally { await session.client.close(); }
}

export const assertSpeakAppToolNames = (names: readonly string[]): void =>
  assertReadOnlyTools(names.map((name) => ({ name, description: '', inputSchema: { type: 'object' } })));
