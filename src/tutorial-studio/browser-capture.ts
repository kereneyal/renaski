import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WELCOME_STEPS, stepDone } from '../web/welcome-steps';

/*
 * Verified Browser-Capture Pipeline for Tutorial Studio.
 *
 * Drives headless Chrome over the Chrome DevTools Protocol (CDP) against the
 * isolated Tutorial Studio server, executes real UI form submissions and
 * navigations, and enforces strict pre-capture assertions (route, database user
 * state, visible DOM values, and target element bounds) before writing any
 * screenshot or video frame.
 */

const DEFAULT_CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export class CaptureValidationError extends Error {
  constructor(
    readonly stepId: string,
    message: string,
  ) {
    super(`Capture validation failed [${stepId}]: ${message}`);
    this.name = 'CaptureValidationError';
  }
}

export interface ExpectedUserState {
  aiReady?: boolean;
  profileReady?: boolean;
  placeSet?: boolean;
  confirmedAchievements?: number;
  jobCount?: number;
  scoredCount?: number;
  routineSet?: boolean;
  setupCompleted?: boolean;
  doneStepCount?: number;
}

export interface HighlightSpec {
  selector: string;
  textContains?: string;
  stepBadge: string;
  label: string;
}

export interface CaptureFrameSpec {
  stepId: string;
  expectedRoute: string;
  expectedUserState: ExpectedUserState;
  expectedVisibleTexts: string[];
  forbiddenVisibleTexts?: string[];
  highlight: HighlightSpec;
  outputPaths: string[];
}

export interface CaptureValidationResult {
  stepId: string;
  verifiedRoute: string;
  verifiedUserState: ExpectedUserState;
  verifiedVisibleTexts: string[];
  highlightBounds: { x: number; y: number; width: number; height: number };
  focusBox: [number, number];
  outputPaths: string[];
}

interface CdpClient {
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  on(method: string, fn: (params: Record<string, unknown>) => void): () => void;
  close(): void;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function connectCdp(wsUrl: string): Promise<CdpClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void; method: string }>();
    const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
    let nextId = 1;

    const on = (method: string, fn: (params: Record<string, unknown>) => void) => {
      if (!listeners.has(method)) listeners.set(method, new Set());
      listeners.get(method)!.add(fn);
      return () => listeners.get(method)?.delete(fn);
    };

    const send = <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
      new Promise<T>((res, rej) => {
        const id = nextId++;
        pending.set(id, { res: res as (v: unknown) => void, rej, method });
        ws.send(JSON.stringify({ id, method, params }));
      });

    ws.onopen = () => resolve({ send, on, close: () => ws.close() });
    ws.onerror = () => reject(new Error('Tutorial Studio: CDP WebSocket connection failed'));
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
        error?: { message: string };
      };
      if (!msg.id) {
        if (msg.method) {
          for (const fn of listeners.get(msg.method) ?? []) fn(msg.params ?? {});
        }
        return;
      }
      const call = pending.get(msg.id);
      if (!call) return;
      pending.delete(msg.id);
      if (msg.error) call.rej(new Error(`${call.method}: ${msg.error.message}`));
      else call.res(msg.result);
    };
  });
}

async function launchHeadlessChrome(profileDir: string, chromeBin = DEFAULT_CHROME_BIN): Promise<{ chrome: ChildProcess; wsUrl: string }> {
  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--window-size=1920,1080',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  const portFile = path.join(profileDir, 'DevToolsActivePort');
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    try {
      const raw = fs.readFileSync(portFile, 'utf8');
      const port = Number(raw.split('\n')[0]);
      if (!Number.isFinite(port) || port <= 0) continue;
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = (await res.json()) as { type: string; webSocketDebuggerUrl?: string }[];
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) {
        return { chrome, wsUrl: page.webSocketDebuggerUrl };
      }
    } catch {
      // Wait until DevToolsActivePort is ready.
    }
  }
  chrome.kill('SIGKILL');
  throw new Error('Tutorial Studio: Chrome did not open its DevTools port in time');
}

export interface StudioBrowserSession {
  goto(routePath: string): Promise<void>;
  fillAndSubmit(formSelector: string, fields: Record<string, string | string[]>): Promise<void>;
  clickAndNavigate(selector: string, textContains?: string): Promise<void>;
  assertAndCaptureFrame(spec: CaptureFrameSpec): Promise<CaptureValidationResult>;
  close(): Promise<void>;
}

/**
 * Opens an isolated 1920x1080 headless Chrome session connected to `baseUrl`.
 */
export async function createStudioBrowserSession(baseUrl: string): Promise<StudioBrowserSession> {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-tutorial-studio-chrome-'));
  const { chrome, wsUrl } = await launchHeadlessChrome(profileDir);
  const cdp = await connectCdp(wsUrl);
  const pageErrors: string[] = [];

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  });

  cdp.on('Runtime.exceptionThrown', (params) => {
    const details = params.exceptionDetails as { text?: string } | undefined;
    if (details?.text) pageErrors.push(details.text);
  });

  const evalJs = async <T = unknown>(expression: string): Promise<T> => {
    const out = await cdp.send<{ result: { value: T }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (out.exceptionDetails) {
      throw new Error(`Browser evaluation error: ${out.exceptionDetails.text ?? 'unknown'}`);
    }
    return out.result.value;
  };

  const applyReadabilityScale = async (): Promise<void> => {
    await evalJs(`(() => {
      let style = document.getElementById('__studio-scale');
      if (!style) {
        style = document.createElement('style');
        style.id = '__studio-scale';
        style.textContent = 'html { font-size: 17.5px !important; } html, body { width: 100%; height: 100%; overflow: hidden; } *, *::before, *::after { transition-duration: 0s !important; animation-duration: 0s !important; }';
        document.head.appendChild(style);
      }
      const existing = document.getElementById('__studio-highlight');
      if (existing) existing.remove();
      return true;
    })()`);
  };

  const waitForLoad = (): Promise<void> =>
    new Promise((resolve) => {
      const timeout = setTimeout(() => {
        off();
        resolve();
      }, 8_000);
      const off = cdp.on('Page.loadEventFired', () => {
        clearTimeout(timeout);
        off();
        resolve();
      });
    });

  const goto = async (routePath: string): Promise<void> => {
    const targetUrl = routePath.startsWith('http') ? routePath : `${baseUrl}${routePath}`;
    const loaded = waitForLoad();
    await cdp.send('Page.navigate', { url: targetUrl });
    await loaded;
    await sleep(250);
    await applyReadabilityScale();
  };

  const fillAndSubmit = async (
    formSelector: string,
    fields: Record<string, string | string[]>,
  ): Promise<void> => {
    const loaded = waitForLoad();
    const submitted = await evalJs<{ ok: boolean; error?: string }>(`(() => {
      const form = document.querySelector(${JSON.stringify(formSelector)});
      if (!form || !(form instanceof HTMLFormElement)) {
        return { ok: false, error: 'Form not found: ' + ${JSON.stringify(formSelector)} };
      }
      let parent = form.parentElement;
      while (parent) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
        parent = parent.parentElement;
      }
      const entries = ${JSON.stringify(fields)};
      for (const [name, rawVal] of Object.entries(entries)) {
        if (Array.isArray(rawVal)) {
          const boxes = [...form.querySelectorAll('input[type="checkbox"]')].filter((el) => el.getAttribute('name') === name);
          if (boxes.length > 0) {
            for (const box of boxes) {
              box.checked = rawVal.includes(box.value);
              box.dispatchEvent(new Event('change', { bubbles: true }));
            }
            continue;
          }
        }
        const strVal = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal);
        const radios = [...form.querySelectorAll('input[type="radio"]')].filter((el) => el.getAttribute('name') === name);
        if (radios.length > 0) {
          for (const radio of radios) {
            radio.checked = radio.value === strVal;
            if (radio.checked) radio.dispatchEvent(new Event('change', { bubbles: true }));
          }
          continue;
        }
        const control = [...form.querySelectorAll('input, select, textarea')].find((el) => el.getAttribute('name') === name);
        if (!control) {
          return { ok: false, error: 'Control "' + name + '" not found inside ' + ${JSON.stringify(formSelector)} };
        }
        control.value = strVal;
        control.dispatchEvent(new Event('input', { bubbles: true }));
        control.dispatchEvent(new Event('change', { bubbles: true }));
      }
      form.submit();
      return { ok: true };
    })()`);

    if (!submitted?.ok) {
      throw new Error(`Tutorial Studio form submission failed: ${submitted?.error ?? 'unknown'}`);
    }
    await loaded;
    await sleep(300);
    await applyReadabilityScale();
  };

  const clickAndNavigate = async (selector: string, textContains?: string): Promise<void> => {
    const loaded = waitForLoad();
    const clicked = await evalJs<{ ok: boolean; error?: string }>(`(() => {
      const candidates = [...document.querySelectorAll(${JSON.stringify(selector)})];
      const matchText = ${JSON.stringify(textContains ?? '')};
      const target = candidates.find((el) => !matchText || (el.textContent || '').replace(/\\s+/g, ' ').trim().includes(matchText));
      if (!target || !(target instanceof HTMLElement)) {
        return { ok: false, error: 'Element not found: ' + ${JSON.stringify(selector)} + (matchText ? ' (' + matchText + ')' : '') };
      }
      let parent = target.parentElement;
      while (parent) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
        parent = parent.parentElement;
      }
      const form = target.closest('form');
      if (form && (target.tagName === 'BUTTON' || (target.tagName === 'INPUT' && target.getAttribute('type') === 'submit'))) {
        form.submit();
      } else {
        target.click();
      }
      return { ok: true };
    })()`);
    if (!clicked?.ok) {
      throw new Error(`Tutorial Studio click failed: ${clicked?.error ?? 'unknown'}`);
    }
    await loaded;
    await sleep(300);
    await applyReadabilityScale();
  };

  const assertAndCaptureFrame = async (spec: CaptureFrameSpec): Promise<CaptureValidationResult> => {
    await applyReadabilityScale();

    if (pageErrors.length > 0) {
      throw new CaptureValidationError(spec.stepId, `uncaught page error(s): ${pageErrors.join('; ')}`);
    }

    // 1. Verify current browser route.
    const browserState = await evalJs<{ route: string; pathname: string; bodyText: string; title: string }>(`(() => ({
      route: window.location.pathname + window.location.search,
      pathname: window.location.pathname,
      bodyText: document.body ? document.body.innerText : '',
      title: document.title || '',
    }))()`);

    const matchesRoute =
      browserState.route === spec.expectedRoute ||
      browserState.pathname === spec.expectedRoute ||
      (spec.expectedRoute.endsWith('/') &&
        (browserState.route.startsWith(spec.expectedRoute) || browserState.pathname.startsWith(spec.expectedRoute)));

    if (!matchesRoute) {
      throw new CaptureValidationError(
        spec.stepId,
        `route mismatch: expected "${spec.expectedRoute}", got "${browserState.route}"`,
      );
    }

    // 2. Verify database / user state.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { loadWelcomeContext } = require('../web/welcome-facts') as typeof import('../web/welcome-facts');
    const { facts } = await loadWelcomeContext();
    const doneStepCount = WELCOME_STEPS.filter((step) => stepDone(step, facts)).length;
    const actualUserState: ExpectedUserState = {
      aiReady: facts.aiReady,
      profileReady: facts.profileReady,
      placeSet: facts.placeSet,
      confirmedAchievements: facts.confirmedAchievements,
      jobCount: facts.jobCount,
      scoredCount: facts.scoredCount,
      routineSet: facts.routineSet,
      setupCompleted: facts.setupCompletedAt !== null,
      doneStepCount,
    };

    for (const [key, expectedVal] of Object.entries(spec.expectedUserState) as [keyof ExpectedUserState, unknown][]) {
      if (expectedVal === undefined) continue;
      const actualVal = actualUserState[key];
      if (actualVal !== expectedVal) {
        throw new CaptureValidationError(
          spec.stepId,
          `user state "${key}" mismatch: expected ${JSON.stringify(expectedVal)}, got ${JSON.stringify(actualVal)}`,
        );
      }
    }

    // 3. Verify visible DOM text values & forbidden text.
    const normalizedBody = browserState.bodyText.replace(/\s+/g, ' ');
    for (const expectedText of spec.expectedVisibleTexts) {
      const normalizedExpected = expectedText.replace(/\s+/g, ' ');
      if (!normalizedBody.includes(normalizedExpected)) {
        throw new CaptureValidationError(
          spec.stepId,
          `expected visible text "${expectedText}" was not found on ${browserState.route}`,
        );
      }
    }

    const forbidden = spec.forbiddenVisibleTexts ?? ['Internal Server Error', 'Unhandled Rejection'];
    for (const bad of forbidden) {
      if (normalizedBody.includes(bad)) {
        throw new CaptureValidationError(spec.stepId, `forbidden text "${bad}" appeared on ${browserState.route}`);
      }
    }

    // 4. Locate target highlight element, scroll into view if needed, assert bounds, and inject highlight callout.
    const highlightResult = await evalJs<{
      ok: boolean;
      error?: string;
      bounds?: { x: number; y: number; width: number; height: number };
    }>(`(() => {
      const existing = document.getElementById('__studio-highlight');
      if (existing) existing.remove();

      const sel = ${JSON.stringify(spec.highlight.selector)};
      const matchText = ${JSON.stringify(spec.highlight.textContains ?? '')};
      const candidates = [...document.querySelectorAll(sel)].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const target = candidates.find((el) => !matchText || (el.textContent || '').replace(/\\s+/g, ' ').trim().includes(matchText)) || candidates[0];
      if (!target || !(target instanceof HTMLElement)) {
        return { ok: false, error: 'Highlight target not found: ' + sel };
      }

      const main = document.getElementById('main');
      const initialRect = target.getBoundingClientRect();
      if (main && initialRect.bottom > window.innerHeight - 16) {
        main.scrollBy({ top: Math.max(0, initialRect.bottom - (window.innerHeight - 24)), behavior: 'instant' });
      }

      const rect = target.getBoundingClientRect();
      if (rect.width < 30 || rect.height < 20) {
        return { ok: false, error: 'Highlight target too small: ' + JSON.stringify(rect) };
      }

      const overlay = document.createElement('div');
      overlay.id = '__studio-highlight';
      const pad = 6;
      const left = Math.max(8, Math.round(rect.left - pad));
      const top = Math.max(8, Math.round(rect.top - pad));
      const width = Math.min(window.innerWidth - left - 8, Math.round(rect.width + pad * 2));
      const height = Math.min(window.innerHeight - top - 8, Math.round(rect.height + pad * 2));

      Object.assign(overlay.style, {
        position: 'fixed',
        left: left + 'px',
        top: top + 'px',
        width: width + 'px',
        height: height + 'px',
        border: '2.5px solid #9D2463',
        borderRadius: '10px',
        boxShadow: '0 0 0 4px rgba(157, 36, 99, 0.14)',
        pointerEvents: 'none',
        zIndex: '2147483640',
      });

      const badge = document.createElement('div');
      badge.textContent = ${JSON.stringify(`${spec.highlight.stepBadge} · ${spec.highlight.label}`)};
      Object.assign(badge.style, {
        position: 'absolute',
        right: '10px',
        top: top > 36 ? '-28px' : '8px',
        background: '#7A1C4B',
        color: '#FFFFFF',
        font: '600 12px/1.2 Inter, system-ui, sans-serif',
        padding: '5px 10px',
        borderRadius: '9999px',
        boxShadow: '0 2px 8px rgba(0,0,0,0.18)',
        whiteSpace: 'nowrap',
      });
      overlay.appendChild(badge);
      document.body.appendChild(overlay);

      return {
        ok: true,
        bounds: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
      };
    })()`);

    if (!highlightResult?.ok || !highlightResult.bounds) {
      throw new CaptureValidationError(spec.stepId, highlightResult?.error ?? 'Failed to highlight target element');
    }

    await sleep(100);

    // 5. Capture 1920x1080 PNG screenshot.
    const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    const pngBuffer = Buffer.from(shot.data, 'base64');
    if (pngBuffer.length < 10_000) {
      throw new CaptureValidationError(spec.stepId, `captured PNG is unexpectedly small (${pngBuffer.length} bytes)`);
    }

    for (const outPath of spec.outputPaths) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, pngBuffer);
    }

    // Remove highlight overlay after capture so subsequent interactions see clean DOM.
    await evalJs(`(() => {
      const existing = document.getElementById('__studio-highlight');
      if (existing) existing.remove();
      return true;
    })()`);

    const cx = Math.min(0.8, Math.max(0.2, (highlightResult.bounds.x + highlightResult.bounds.width / 2) / 1920));
    const cy = Math.min(0.8, Math.max(0.2, (highlightResult.bounds.y + highlightResult.bounds.height / 2) / 1080));

    return {
      stepId: spec.stepId,
      verifiedRoute: browserState.route,
      verifiedUserState: actualUserState,
      verifiedVisibleTexts: spec.expectedVisibleTexts,
      highlightBounds: highlightResult.bounds,
      focusBox: [Number(cx.toFixed(2)), Number(cy.toFixed(2))],
      outputPaths: spec.outputPaths,
    };
  };

  const close = async (): Promise<void> => {
    try {
      cdp.close();
    } catch {
      // ignore
    }
    try {
      chrome.kill('SIGKILL');
    } catch {
      // ignore
    }
    await sleep(250);
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore cleanup race on macOS tmpdir
    }
  };

  return {
    goto,
    fillAndSubmit,
    clickAndNavigate,
    assertAndCaptureFrame,
    close,
  };
}
