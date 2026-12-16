/*
 * The page the desktop window shows while the launcher starts the database
 * and the dashboard, and the rules for leaving it. Pure, so the root test
 * suite holds it; `desktop/src/main.ts` reads the files and loads the page.
 *
 * On a first launch the Quantum Sphinx symbol is revealed from its core
 * outwards and settles into the Renaski identity. Every later launch, and
 * anyone who asks for reduced motion, gets the still identity. The approved
 * SVG files are used as they are: the motion is masks, light and scale around
 * them, never a change to the artwork. There is no video, sound or script.
 */

/** The approved brand files, as the dashboard serves them and the package already carries them. */
export const START_SYMBOL = 'src/web/public/brand/Renaski-Quantum-Minimal-NB3-Recovery-Candidate-01.svg';
export const START_WORDMARK = 'src/web/public/brand/W2-A-balanced-quantum-purple-on-white.svg';

/** The dashboard's light surface (web/tokens.ts), so the window does not change colour when Welcome opens. */
export const START_SURFACE = '#f8f5f1';

export type StartMode = 'motion' | 'still';

/** The whole sequence: the symbol is still and the wordmark is in place. */
export const MOTION_MS = 1_600;
/** The finished identity has been held, still, for 1.2 s: from here on the dashboard may replace the page. */
export const SETTLED_MS = 2_800;
/** The page fades while the dashboard is already loading, so the fade adds no wait. */
const LEAVE_MS = 160;

/** The full motion plays once: on a profile with no database yet that has not shown it, unless the person asks for reduced motion. */
export function startMode(facts: { hasDatabase: boolean; alreadyShown: boolean; reducedMotion: boolean }): StartMode {
  return facts.hasDatabase || facts.alreadyShown || facts.reducedMotion ? 'still' : 'motion';
}

/**
 * How long a dashboard that is already up waits for the identity to settle. Only
 * the first-launch motion ever waits, and never past SETTLED_MS; a page that
 * never appeared (`shownMs` null) holds nothing back.
 */
export function holdMs(mode: StartMode, shownMs: number | null): number {
  if (mode === 'still' || shownMs === null) return 0;
  return Math.min(SETTLED_MS, Math.max(0, SETTLED_MS - shownMs));
}

/** The symbol's box on the page. The core's centre is (499, 573) in the file's 1024-unit drawing. */
const BOX = 280;
const unit = (n: number): string => `${((n * BOX) / 1024).toFixed(2)}px`;
const CORE_X = unit(499);
const CORE_Y = unit(573);

const dataUri = (svg: string): string => `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;

const STYLE = `
@property --reveal { syntax: '<length>'; inherits: false; initial-value: 190px; }
@property --ring { syntax: '<length>'; inherits: false; initial-value: 0px; }
@property --wave { syntax: '<length>'; inherits: false; initial-value: 0px; }
html, body { height: 100%; margin: 0; background: ${START_SURFACE}; }
body { display: grid; place-content: center; justify-items: center; overflow: hidden; color: #3d4859; font: 14px/20px system-ui, sans-serif; cursor: default; user-select: none; }
main { display: grid; justify-items: center; transition: opacity ${LEAVE_MS}ms ease-out; }
body.leaving main { opacity: 0; }
.mark { position: relative; width: ${BOX}px; height: ${BOX}px; transform-origin: ${CORE_X} ${CORE_Y}; }
.mark > * { position: absolute; inset: 0; }
.symbol { background: var(--symbol) center / 100% 100% no-repeat; }
.ring, .light { opacity: 0; }
.ring { inset: -60px; background: radial-gradient(circle at calc(${CORE_X} + 60px) calc(${CORE_Y} + 60px), transparent calc(var(--ring) - 9px), rgb(99 229 245 / 0.35) calc(var(--ring) - 3px), rgb(58 200 222) var(--ring), transparent calc(var(--ring) + 2px)); }
.light { background: radial-gradient(circle at ${CORE_X} ${CORE_Y}, transparent calc(var(--wave) - 34px), rgb(99 229 245 / 0.95) calc(var(--wave) - 10px), rgb(235 253 255) var(--wave), transparent calc(var(--wave) + 8px)); -webkit-mask: var(--symbol) center / 100% 100% no-repeat; mask: var(--symbol) center / 100% 100% no-repeat; }
.wordmark { display: block; width: 190px; height: auto; margin-top: 2px; }
.status { margin: 20px 0 0; min-height: 20px; animation: appear 300ms ease-out 2500ms backwards; }
@keyframes appear { from { opacity: 0; } }
/* Never during the hold: only a start that outlasts it gets the words. */
.motion .status { animation-delay: ${SETTLED_MS + 500}ms; }
.motion .mark { animation: draw-back ${MOTION_MS}ms cubic-bezier(0.22, 0.7, 0.2, 1) backwards; }
.motion .symbol { animation: wake 250ms ease-out backwards, reveal 650ms cubic-bezier(0.35, 0, 0.35, 1) 250ms; -webkit-mask: radial-gradient(circle at ${CORE_X} ${CORE_Y}, #000 var(--reveal), transparent calc(var(--reveal) * 1.12)); mask: radial-gradient(circle at ${CORE_X} ${CORE_Y}, #000 var(--reveal), transparent calc(var(--reveal) * 1.12)); }
.motion .ring { animation: ring 700ms cubic-bezier(0.3, 0, 0.5, 1) 220ms; }
.motion .light { animation: light 600ms cubic-bezier(0.35, 0.1, 0.65, 0.9) 780ms; }
.motion .wordmark { animation: rise 400ms cubic-bezier(0.2, 0.8, 0.2, 1) ${MOTION_MS - 400}ms backwards; }
@keyframes draw-back { from { transform: scale(1.15); } }
@keyframes wake { from { opacity: 0; --reveal: 0px; } to { opacity: 1; --reveal: 13px; } }
@keyframes reveal { from { --reveal: 13px; } to { --reveal: 160px; } }
@keyframes ring { 0% { opacity: 0; --ring: 13px; } 15% { opacity: 1; } 60% { opacity: 0.7; } 100% { opacity: 0; --ring: 185px; } }
@keyframes light { 0% { opacity: 0; --wave: 14px; } 20% { opacity: 0.9; } 80% { opacity: 0.8; } 100% { opacity: 0; --wave: 165px; } }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } }
@media (prefers-reduced-motion: reduce) {
  *, .motion * { animation: none !important; transition: none !important; }
  .ring, .light { display: none; }
}
`;

/** The start page as a self-contained document. The status line is for a start that takes a while; it shows up late, so a quick one never flashes it. */
export function startPageHtml(input: { mode: StartMode; firstLaunch: boolean; symbolSvg: string; wordmarkSvg: string }): string {
  const status = input.firstLaunch ? 'Setting up Renaski. The first start takes longer.' : 'Starting Renaski…';
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renaski</title>' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">` +
    `<style>:root { --symbol: url("${dataUri(input.symbolSvg)}"); }${STYLE}</style></head>` +
    `<body class="${input.mode}"><main>` +
    '<div class="mark" aria-hidden="true"><div class="symbol"></div><div class="light"></div><div class="ring"></div></div>' +
    `<img class="wordmark" src="${dataUri(input.wordmarkSvg)}" alt="Renaski">` +
    `<p class="status" role="status">${status}</p>` +
    '</main></body></html>'
  );
}
