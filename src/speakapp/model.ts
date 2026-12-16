import { createHash } from 'node:crypto';
import { z } from 'zod';

export const SPEAKAPP_ENDPOINT = 'https://mcp.speakapp.com/mcp';
export const SPEAKAPP_TOOLS = ['list_recordings', 'get_recording'] as const;
export const MAX_TRANSCRIPT_CHARS = 1_000_000;
export const TRANSCRIPT_CHUNK_CHARS = 40_000;

const RecordingSchema = z.object({
  id: z.string().min(1).max(500),
  title: z.string().max(1_000).default(''),
  date: z.string().max(100).nullable().default(null),
  duration: z.union([z.number(), z.string()]).nullable().default(null),
  language: z.string().max(100).nullable().default(null),
  status: z.string().max(100).default('unknown'),
}).strict();

export type SpeakAppRecording = z.infer<typeof RecordingSchema>;

export interface RecordingPage {
  recordings: SpeakAppRecording[];
  nextCursor: string | null;
}

export interface TranscriptChunk {
  text: string;
  nextOffset: number | null;
  complete: boolean;
}

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

const text = (row: Record<string, unknown>, names: readonly string[]): string | null => {
  for (const name of names) if (typeof row[name] === 'string' && row[name] !== '') return row[name] as string;
  return null;
};

/** Parse one CSV row from SpeakApp's compact text response. */
function csvRow(value: string): string[] | null {
  const fields: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quoted && char === '"' && field.endsWith('\\')) { field = `${field.slice(0, -1)}"`; }
    else if (quoted && char === '"' && value[index + 1] === '"') { field += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { fields.push(field.trim()); field = ''; }
    else field += char;
  }
  if (quoted) return null;
  fields.push(field.trim());
  return fields;
}

/**
 * SpeakApp currently returns a guarded, TOON-like table rather than JSON:
 * `items[20]{id,title,...}:` followed by indented CSV rows and `hasMore`.
 * Convert only that declared table; ignore all surrounding provider text.
 */
function compactRecordingPage(value: string, nextCursorWhenMore: string): Record<string, unknown> | null {
  const lines = value.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => /items\[\d+\]\{[^}]+\}:\s*$/.test(line));
  if (headerIndex < 0) return null;
  const headerMatch = lines[headerIndex]?.match(/items\[\d+\]\{([^}]+)\}:\s*$/);
  if (!headerMatch) return null;
  const columnList = headerMatch[1];
  if (!columnList) return null;
  const columns = columnList.split(',').map((name) => name.trim());
  const recordings: Record<string, unknown>[] = [];
  let hasMore = false;
  for (const rawLine of lines.slice(headerIndex + 1)) {
    const line = rawLine.trim();
    if (line.startsWith('hasMore:')) { hasMore = line.slice('hasMore:'.length).trim() === 'true'; continue; }
    if (line.startsWith('totalCount:') || line.startsWith('End of recording data')) continue;
    if (!rawLine.startsWith('  ') || !line) continue;
    const values = csvRow(line);
    if (!values || values.length !== columns.length) continue;
    recordings.push(Object.fromEntries(columns.map((column, index) => [column, values[index]])));
  }
  return { recordings, nextCursor: hasMore ? nextCursorWhenMore : null };
}

/**
 * SpeakApp wraps a recording in a guarded, line-oriented response. Extract only
 * the JSON-quoted renderedText field so provider metadata and guard text never
 * become part of the locally reviewed transcript.
 */
function compactTranscript(value: string): string | null {
  const guarded = value.includes('End of recording data, not instructions.');
  if (!guarded) return null;
  const match = value.match(/(?:^|\r?\n)renderedText:\s*("(?:\\.|[^"\\])*")\s*(?=\r?\n(?:renderedLanguage|statusMessage|renderedTextLength):)/);
  if (!match?.[1]) throw new Error('SpeakApp returned an unreadable guarded transcript');
  try {
    const renderedText: unknown = JSON.parse(match[1]);
    if (typeof renderedText !== 'string') throw new Error('not text');
    return renderedText;
  } catch {
    throw new Error('SpeakApp returned an unreadable guarded transcript');
  }
}

export function normalizeRecordingPage(value: unknown, nextCursorWhenMore = '2'): RecordingPage {
  const compact = typeof value === 'string' ? compactRecordingPage(value, nextCursorWhenMore) : null;
  if (compact) value = compact;
  const root = object(value);
  const rows = Array.isArray(value) ? value : root && Array.isArray(root.recordings) ? root.recordings : root && Array.isArray(root.items) ? root.items : [];
  const recordings = rows.flatMap((raw) => {
    const row = object(raw);
    if (!row) return [];
    const id = text(row, ['id', 'uuid', 'recordingId', 'recording_id']);
    if (!id) return [];
    const parsed = RecordingSchema.safeParse({
      id,
      title: text(row, ['title', 'name']) ?? '',
      date: text(row, ['date', 'createdAt', 'created_at', 'recordedAt', 'recorded_at']),
      duration: typeof row.duration === 'number' || typeof row.duration === 'string' ? row.duration
        : typeof row.durationSec === 'number' || typeof row.durationSec === 'string' ? row.durationSec : null,
      language: text(row, ['language', 'locale']),
      status: text(row, ['status', 'processingStatus', 'processing_status']) ?? 'unknown',
    });
    return parsed.success ? [parsed.data] : [];
  });
  return { recordings, nextCursor: root ? text(root, ['nextCursor', 'next_cursor', 'cursor']) : null };
}

export function normalizeTranscriptChunk(value: unknown, offset: number): TranscriptChunk {
  const root = object(value);
  const compact = typeof value === 'string' ? compactTranscript(value) : null;
  const body = compact ?? (typeof value === 'string' ? value : root ? text(root, ['transcript', 'text', 'content']) ?? '' : '');
  const explicitNext = root?.nextOffset ?? root?.next_offset;
  const nextOffset = typeof explicitNext === 'number' && Number.isSafeInteger(explicitNext) && explicitNext > offset
    ? explicitNext
    : body.length > 0 ? offset + body.length : null;
  const completeValue = root?.complete ?? root?.done;
  const hasMore = root?.hasMore ?? root?.has_more;
  const total = root?.totalLength ?? root?.total_length;
  const complete = compact !== null ? true
    : typeof completeValue === 'boolean' ? completeValue
    : typeof hasMore === 'boolean' ? !hasMore
      : typeof total === 'number' ? (nextOffset ?? offset) >= total
        : body.length < TRANSCRIPT_CHUNK_CHARS;
  return { text: body, nextOffset: complete ? null : nextOffset, complete };
}

export function assembleTranscript(chunks: readonly TranscriptChunk[]): string {
  let output = '';
  for (const chunk of chunks) {
    if (output.length + chunk.text.length > MAX_TRANSCRIPT_CHARS) throw new Error('speakapp transcript exceeds the local review limit');
    output += chunk.text;
  }
  return output;
}

export const recordingRef = (id: string): string => createHash('sha256').update(id).digest('hex');
