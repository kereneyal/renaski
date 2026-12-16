/*
 * The order a package is signed in (ADR 1064, P3-M1a). Pure and deterministic:
 * the same files give the same list. A signature on a bundle seals what is
 * inside it, so every file is signed before the bundle that holds it, and every
 * bundle before the one around it: leaves first, the app last. Within a level
 * the order is by path, so two runs cannot differ.
 */

export interface SigningUnit {
  /** Relative to the .app; '' is the app itself. */
  path: string;
  kind: 'file' | 'bundle';
}

const depth = (p: string): number => (p === '' ? 0 : p.split('/').length);
const byDepthThenPath = (a: string, b: string): number => depth(b) - depth(a) || (a < b ? -1 : a > b ? 1 : 0);

/** `machOFiles` are the paths of the native files, `bundles` the folders that are bundles (`.app`, `.framework`, `.xpc`); neither list includes the app itself. */
export function signingOrder(machOFiles: readonly string[], bundles: readonly string[]): SigningUnit[] {
  const files = [...new Set(machOFiles)].sort(byDepthThenPath).map((path): SigningUnit => ({ path, kind: 'file' }));
  const inner = [...new Set(bundles)].filter((b) => b !== '').sort(byDepthThenPath).map((path): SigningUnit => ({ path, kind: 'bundle' }));
  return [...files, ...inner, { path: '', kind: 'bundle' }];
}

/** Whether a folder name makes it a bundle that is signed as one. */
export function isBundleFolder(name: string): boolean {
  return /\.(app|framework|xpc)$/.test(name);
}

/** What is wrong with an order: a bundle before something inside it, or an item twice. Empty when it is a sound leaf-first order. */
export function orderProblems(order: readonly SigningUnit[]): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  order.forEach((u, i) => {
    if (seen.has(u.path + u.kind)) problems.push(`${u.path || '(app)'} is listed twice`);
    seen.set(u.path + u.kind, i);
  });
  order.forEach((u, i) => {
    if (u.kind !== 'bundle') return;
    order.forEach((other, j) => {
      const inside = u.path === '' ? other.path !== '' : other.path.startsWith(`${u.path}/`);
      if (inside && j > i) problems.push(`${other.path} is signed after ${u.path || '(app)'}, which seals it`);
    });
  });
  return problems;
}
