import { readFile } from 'node:fs/promises';

export async function nativeUxFixture() {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/renderer-parity.json', import.meta.url), 'utf8')).board;
  fixture.nodes.push({ id: 'gamma', kind: 'item', label: 'Delivery item', parentId: 'delivery', data: {} });
  fixture.layout.gamma = { x: 20, y: 80 };
  return fixture;
}
