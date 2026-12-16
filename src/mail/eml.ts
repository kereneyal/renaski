import { decodeText } from '../datasets/decode';
import { decodeHtmlEntities, stripHtml } from '../http';

/*
 * A saved e-mail (.eml, RFC 5322 + MIME) read into what the job extraction
 * needs (ADR 1027): who sent it, its subject and date, its text, and every
 * http(s) link with the words around it. Pure: bytes in, a value out. The
 * mail is data — nothing in it is followed, opened or answered, no image is
 * loaded and no attachment is read.
 */

/** One file of this size at most; a job alert is a few hundred kilobytes. */
export const MAX_EML_BYTES = 5 * 1024 * 1024;
/** Files one upload may carry. */
export const MAX_EML_FILES = 20;

/** A forwarded mail inside a mail inside a mail…: deeper than this is not read. */
const MAX_DEPTH = 5;
/** Parts read in one mail, all levels together. */
const MAX_PARTS = 50;
/** Links kept from one mail. */
const MAX_LINKS = 500;
/** The HTML read for links: an alert's links sit near its top, and the regex below stays linear on this much. */
const MAX_LINK_HTML_CHARS = 1_000_000;
/** What an anchor may hold between `<a …>` and `</a>`; a longer one is not a link anyone reads. */
const MAX_ANCHOR_CHARS = 2_000;
/** Markup after an anchor read for its context (the company, the place). */
const CONTEXT_HTML_CHARS = 600;
const MAX_CONTEXT_CHARS = 200;
const CONTEXT_LINES = 3;
const MAX_TEXT_CHARS = 200_000;

export interface MailSender {
  name: string | null;
  address: string | null;
  /** The address's domain, lower-cased: what the page shows of who sent it. */
  domain: string | null;
}

export interface MailLink {
  url: string;
  /** The link's own words (an anchor's text, or the plain-text line it sits on). */
  text: string;
  /** The words right after it: where an alert names the company and the place. */
  context: string;
}

export interface ParsedMail {
  from: MailSender | null;
  subject: string;
  date: Date | null;
  messageId: string | null;
  text: string;
  links: MailLink[];
}

interface Headers {
  get(name: string): string | null;
}

/** Bytes as a string of the same code units: every MIME decision is made on it, and a body goes back to bytes before its charset is read. */
const asBinary = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
const fromBinary = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'latin1'));

function decodeCharset(bytes: Uint8Array, charset: string | null): string {
  if (charset) {
    try {
      return new TextDecoder(charset.trim().toLowerCase()).decode(bytes);
    } catch {
      // A label TextDecoder does not know: the reader that guesses.
    }
  }
  return decodeText(bytes).text;
}

/** Header and body: the first empty line ends the headers. */
function splitEntity(raw: string): { head: string; body: string } {
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match) return { head: raw, body: '' };
  return { head: raw.slice(0, match.index), body: raw.slice(match.index + match[0].length) };
}

function parseHeaders(head: string): Headers {
  const fields = new Map<string, string>();
  // A line that opens with white space continues the one above (RFC 5322 §2.2.3).
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    // The first of a repeated field: the one the sender's own program wrote last.
    if (!fields.has(name)) fields.set(name, line.slice(colon + 1).trim());
  }
  return { get: (name) => fields.get(name) ?? null };
}

/** A header value in words: RFC 2047 encoded words decoded, raw 8-bit text read as UTF-8 or guessed. */
export function decodeHeader(value: string): string {
  const raw = /[\x80-\xff]/.test(value) ? decodeText(fromBinary(value)).text : value;
  // White space between two encoded words is not part of the text.
  return raw
    .replace(/(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[bBqQ]\?)/g, '$1')
    .replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g, (_, charset: string, enc: string, text: string) => {
      const bytes =
        enc.toUpperCase() === 'B'
          ? new Uint8Array(Buffer.from(text, 'base64'))
          : fromBinary(text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))));
      // RFC 2231 lets a language ride after a star: utf-8*en.
      return decodeCharset(bytes, charset.split('*')[0] ?? null);
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** `text/html; charset="utf-8"` → the type and its parameters, names lower-cased. */
function parseContentType(value: string | null): { type: string; params: Record<string, string> } {
  const [type = '', ...rest] = (value ?? 'text/plain').split(';');
  const params: Record<string, string> = {};
  for (const part of rest) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    params[part.slice(0, eq).trim().toLowerCase()] = part.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1');
  }
  return { type: type.trim().toLowerCase() || 'text/plain', params };
}

function decodeTransfer(body: string, encoding: string | null): Uint8Array {
  const enc = (encoding ?? '').trim().toLowerCase();
  if (enc === 'base64') return new Uint8Array(Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64'));
  if (enc === 'quoted-printable') {
    return fromBinary(body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))));
  }
  return fromBinary(body);
}

interface Bodies {
  html: string[];
  plain: string[];
  parts: number;
}

function readEntity(raw: string, depth: number, out: Bodies): void {
  if (depth > MAX_DEPTH || out.parts >= MAX_PARTS) return;
  out.parts++;
  const { head, body } = splitEntity(raw);
  const headers = parseHeaders(head);
  const { type, params } = parseContentType(headers.get('content-type'));
  // An attachment is never read, a text one included: it is a file the mail carries, not the mail.
  if (/^\s*attachment/i.test(headers.get('content-disposition') ?? '')) return;
  if (type.startsWith('multipart/')) {
    const boundary = params.boundary;
    if (!boundary) return;
    const marker = `--${boundary}`;
    const pieces = body.split(marker);
    // Before the first marker is the preamble; a piece that opens with `--` is the end.
    for (const piece of pieces.slice(1)) {
      if (piece.startsWith('--')) break;
      readEntity(piece.replace(/^[ \t]*\r?\n/, ''), depth + 1, out);
    }
    return;
  }
  if (type === 'message/rfc822') {
    readEntity(decodeTransferText(body, headers), depth + 1, out);
    return;
  }
  if (type !== 'text/html' && type !== 'text/plain') return;
  const text = decodeCharset(decodeTransfer(body, headers.get('content-transfer-encoding')), params.charset ?? null);
  (type === 'text/html' ? out.html : out.plain).push(text);
}

/** A forwarded mail's own bytes, still binary: its parts carry their own charsets. */
const decodeTransferText = (body: string, headers: Headers): string => asBinary(decodeTransfer(body, headers.get('content-transfer-encoding')));

/** `"Acme Jobs" <jobs@acme.com>` → its name, address and domain. */
export function parseSender(value: string | null): MailSender | null {
  if (!value) return null;
  const decoded = decodeHeader(value);
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(decoded);
  const bare = angle ? null : /([^\s<>"]+@[^\s<>"]+)/.exec(decoded);
  const address = (angle?.[1] ?? bare?.[1] ?? '').toLowerCase() || null;
  const name = (angle ? decoded.slice(0, angle.index) : '').replace(/^\s*"?|"?\s*$/g, '').trim() || null;
  const domain = address ? (address.split('@')[1] ?? null) : null;
  return { name, address, domain };
}

const httpUrl = (value: string): string | null => {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
};

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The first lines of text after an anchor, joined: "Acme · Tel Aviv". */
function contextOf(text: string): string {
  return text
    .split('\n')
    .map(oneLine)
    .filter((line) => line.length > 0)
    .slice(0, CONTEXT_LINES)
    .join(' · ')
    .slice(0, MAX_CONTEXT_CHARS);
}

const ANCHOR_RE = new RegExp(`<a\\b([^>]{0,${MAX_ANCHOR_CHARS}})>([\\s\\S]{0,${MAX_ANCHOR_CHARS}}?)</a\\s*>`, 'gi');
const HREF_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/** Every http(s) anchor in an HTML body, with its words and the words after it. */
export function htmlLinks(html: string): MailLink[] {
  const source = html.slice(0, MAX_LINK_HTML_CHARS);
  const links: MailLink[] = [];
  for (const match of source.matchAll(ANCHOR_RE)) {
    if (links.length >= MAX_LINKS) break;
    const href = HREF_RE.exec(match[1] ?? '');
    const url = href ? httpUrl(decodeHtmlEntities(href[1] ?? href[2] ?? href[3] ?? '')) : null;
    if (!url) continue;
    const end = (match.index ?? 0) + match[0].length;
    // The next anchor ends the context: its words are its own.
    const after = source.slice(end, end + CONTEXT_HTML_CHARS).split(/<a\b/i)[0] ?? '';
    links.push({ url, text: oneLine(stripHtml(match[2] ?? '')), context: contextOf(stripHtml(after)) });
  }
  return links;
}

const PLAIN_URL_RE = /https?:\/\/[^\s<>"'()[\]]+/g;

/** Every http(s) link in a plain body: its words are the line before the address, or the line above it. */
export function plainLinks(text: string): MailLink[] {
  const lines = text.split(/\r?\n/);
  const links: MailLink[] = [];
  lines.forEach((line, i) => {
    for (const match of line.matchAll(PLAIN_URL_RE)) {
      if (links.length >= MAX_LINKS) return;
      const url = httpUrl(match[0].replace(/[.,;:!?]+$/, ''));
      if (!url) continue;
      const before = oneLine(line.slice(0, match.index).replace(/[:\-–—<(]+\s*$/, ''));
      const above = lines.slice(Math.max(0, i - 2), i).map(oneLine).filter(Boolean).pop() ?? '';
      // The lines below, up to a blank one or the next address: those belong to the next link.
      const next = lines.slice(i + 1, i + 1 + CONTEXT_LINES);
      const stop = next.findIndex((l) => l.trim() === '' || /https?:\/\//.test(l));
      const below = contextOf((stop < 0 ? next : next.slice(0, stop)).join('\n'));
      links.push({ url, text: before || above, context: below });
    }
  });
  return links;
}

function parseDate(value: string | null): Date | null {
  if (!value) return null;
  const at = new Date(value.replace(/\s*\([^)]*\)\s*$/, ''));
  return Number.isNaN(at.getTime()) ? null : at;
}

/** A saved mail read whole. A file that is no mail gives an empty subject, no links and its bytes as text. */
export function parseEml(bytes: Uint8Array): ParsedMail {
  const raw = asBinary(bytes.subarray(0, MAX_EML_BYTES));
  const { head } = splitEntity(raw);
  const headers = parseHeaders(head);
  const bodies: Bodies = { html: [], plain: [], parts: 0 };
  readEntity(raw, 0, bodies);
  // An alert's HTML carries its links with their words; the plain part is the fallback.
  const links = bodies.html.length > 0 ? bodies.html.flatMap(htmlLinks) : bodies.plain.flatMap(plainLinks);
  const text = (bodies.html.length > 0 ? bodies.html.map(stripHtml) : bodies.plain).join('\n\n').slice(0, MAX_TEXT_CHARS);
  return {
    from: parseSender(headers.get('from')),
    subject: decodeHeader(headers.get('subject') ?? ''),
    date: parseDate(headers.get('date')),
    messageId: headers.get('message-id')?.replace(/^<|>$/g, '').trim() || null,
    text,
    links: links.slice(0, MAX_LINKS),
  };
}
