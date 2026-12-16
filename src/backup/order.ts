/*
 * The order a restore inserts tables in (ADR 1005). Pure: a table comes after
 * every table it points at, so each foreign key finds its row. A table that
 * points at itself is fine (its rows are inserted in one statement); a cycle
 * between tables is reported, and the caller restores with triggers off.
 */

export interface ForeignKey {
  from: string;
  to: string;
}

export function insertOrder(tables: readonly string[], keys: readonly ForeignKey[]): { order: string[]; cyclic: string[] } {
  const known = new Set(tables);
  const needs = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]));
  for (const k of keys) {
    if (k.from === k.to || !known.has(k.from) || !known.has(k.to)) continue;
    needs.get(k.from)!.add(k.to);
  }
  const order: string[] = [];
  const placed = new Set<string>();
  let progress = true;
  while (progress) {
    progress = false;
    for (const t of [...tables].sort()) {
      if (placed.has(t)) continue;
      if ([...needs.get(t)!].every((n) => placed.has(n))) {
        order.push(t);
        placed.add(t);
        progress = true;
      }
    }
  }
  const cyclic = tables.filter((t) => !placed.has(t)).sort();
  return { order: [...order, ...cyclic], cyclic };
}
