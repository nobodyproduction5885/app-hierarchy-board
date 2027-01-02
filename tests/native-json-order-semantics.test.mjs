import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
test('Rust owner bridge declares insertion-order retention for all nested JSON Values', async () => {
  const cargo = await readFile(new URL('../src-tauri/Cargo.toml', import.meta.url), 'utf8');
  assert.match(cargo, /^serde_json\s*=\s*\{\s*version\s*=\s*"1"\s*,\s*features\s*=\s*\["preserve_order"\]\s*\}/m);
  const rust = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  assert.match(rust, /payload:\s*Value/);
  assert.match(rust, /json!\(\{"method":method,"payload":payload\}\)/);
});
