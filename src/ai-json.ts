import { logger } from './logger';
import { replyShape } from './json-reply';
import type { AiCallRequest, AiRuntime } from './ai-runtime';
import type { ParseResult } from './text-utils';

// A reply that does not parse gets ONE more try — the model's output varies
// between calls, a second one usually fits the schema.
const PARSE_ATTEMPTS = 2;

const MAX_ERROR_CHARS = 300;
/** A short plain sentence the code itself wrote ("invalid story pack", "story pack not in Hebrew"): letters, spaces and a little punctuation. */
const FIXED_SENTENCE = /^[A-Za-z][A-Za-z ,'-]{0,80}$/;

/**
 * What a log may say about why a reply did not parse. A parser's own fixed
 * sentence passes; a schema's field errors are reduced to the field names; anything else
 * (which could carry a piece of the reply) is replaced by its length. Never longer than 300 characters.
 */
export function safeParseError(error: string): string {
  if (FIXED_SENTENCE.test(error)) return error;
  if (error.startsWith('{')) {
    try {
      const fields = Object.keys(JSON.parse(error) as Record<string, unknown>).filter((k) => /^[A-Za-z0-9_.]{1,40}$/.test(k));
      if (fields.length > 0) return `invalid fields: ${fields.join(', ')}`.slice(0, MAX_ERROR_CHARS);
    } catch { /* fall through */ }
  }
  return `parser error (${error.length} characters)`;
}

export interface JsonAnswer<T> {
  data: T;
  /** Engine marker for the stored row: the model, plus " · fallback" when chain #1 did not answer. */
  model: string;
  chars: number;
  attempt: number;
  ms: number;
}

/**
 * One AI call whose reply is JSON: complete, parse, retry once on a reply
 * that did not parse. Null when no engine answered or both replies failed.
 * A reply that did not parse is `unparsed` on the ledger, not `ok` (#463).
 *
 * A reply cut off inside the JSON is not retried: the budget ran out, not
 * the dice, and the identical call would be cut off identically — that was
 * two full-price calls per attempt before #159.
 */
export async function askForJson<T>(
  ai: Pick<AiRuntime, 'complete' | 'unparsed'>,
  req: AiCallRequest,
  parse: (text: string) => ParseResult<T>,
  context: Record<string, unknown> = {},
): Promise<JsonAnswer<T> | null> {
  // Strict single-attempt mode: one reply, parsed once, never asked again.
  const attempts = req.singleAttempt ? 1 : PARSE_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const started = Date.now();
    const out = await ai.complete({ ...req, json: true });
    if (out === null) return null;
    const parsed = parse(out.text);
    if (parsed.ok) {
      return {
        data: parsed.data,
        model: (out.model || out.providerId) + (out.viaFallback ? ' · fallback' : ''),
        chars: out.text.length,
        attempt,
        ms: Date.now() - started,
      };
    }
    // A reply is private text (a transcript, a person's own stories): none of it is logged. The error,
    // the reply's length and where the parse stopped (an offset and a kind of character) are the diagnosis.
    logger.warn(
      { ...context, label: req.label, attempt, error: safeParseError(parsed.error), ...replyShape(out.text) },
      'ai: reply did not parse',
    );
    await ai.unparsed(out);
    if (parsed.cutOff) return null;
  }
  return null;
}
