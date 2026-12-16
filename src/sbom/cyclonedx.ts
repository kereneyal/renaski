import { createHash } from 'node:crypto';
import type { Component, Inventory } from './model';

/*
 * The inventory as a CycloneDX 1.5 JSON document (ADR 1064, P3-0). Pure and
 * deterministic: components and properties are sorted, there is no timestamp, no
 * tool path and no folder of the machine that built it, and the serial number is
 * derived from the content, so the same package gives the same bytes.
 */

/** SPDX ids the document may state as an expression; anything else is named as a plain licence name. */
const NOT_SPDX = new Set(['krb5']);

function licenses(c: Component): unknown[] {
  const expr = c.license.expression;
  if (!expr) return [{ license: { name: 'NOASSERTION' } }];
  if (c.license.applies.some((id) => NOT_SPDX.has(id) || id.startsWith('LicenseRef'))) return [{ license: { name: expr === 'krb5' ? 'MIT Kerberos 5 licence (krb5)' : expr } }];
  return [{ expression: expr }];
}

function externalReferences(c: Component): unknown[] | undefined {
  if (!c.source) return undefined;
  const type = /github\.com|gitlab\.|git\./.test(c.source) ? 'vcs' : 'website';
  return [{ type, url: c.source }];
}

const prop = (name: string, value: string): { name: string; value: string } => ({ name: `renaski:${name}`, value });

function component(c: Component): Record<string, unknown> {
  const properties = [
    prop('arch', c.arch),
    prop('evidence', c.evidence),
    prop('license-status', c.license.status),
    prop('files', String(c.fileCount)),
    ...c.paths.slice(0, 12).map((p) => prop('path', p)),
    ...c.binaries.slice(0, 20).map((b) => prop('binary', b)),
    ...c.licenseFiles.map((p) => prop('license-file', p)),
    ...c.notes.filter((n) => n.startsWith("owner's rights notice")).map((n) => prop('owner-rights-notice', n)),
  ];
  const out: Record<string, unknown> = {
    type: c.type,
    'bom-ref': c.ref,
    name: c.name,
    version: c.version,
    purl: c.purl,
    licenses: licenses(c),
    properties,
  };
  if (c.supplier) out.supplier = { name: c.supplier };
  const refs = externalReferences(c);
  if (refs) out.externalReferences = refs;
  return out;
}

export function toCycloneDx(inventory: Inventory): string {
  const app = inventory.components.find((c) => c.type === 'application' && c.ref.startsWith('app:'));
  if (!app) throw new Error('the inventory has no application component');
  const rest = inventory.components.filter((c) => c !== app);
  const body = {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      component: { type: 'application', 'bom-ref': app.ref, name: app.name, version: app.version, licenses: licenses(app) },
      properties: [prop('arch', inventory.arch), prop('files', String(inventory.fileCount)), prop('unclaimed-files', String(inventory.unclaimed.length))],
    },
    components: rest.map(component),
  };
  const serial = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const uuid = `${serial.slice(0, 8)}-${serial.slice(8, 12)}-4${serial.slice(13, 16)}-8${serial.slice(17, 20)}-${serial.slice(20, 32)}`;
  return `${JSON.stringify({ ...body, serialNumber: `urn:uuid:${uuid}` }, null, 2)}\n`;
}
