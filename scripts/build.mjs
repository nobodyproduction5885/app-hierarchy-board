import { readFile, writeFile, readdir } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export async function build() {
    const { build: viteBuild } = await import('vite');
    await viteBuild({ configFile: join(root, 'vite.react.config.ts') });
    const dist = join(root, 'dist');
    // One product build for web, connected runtime and Tauri. No volatile metadata.
    const manifest = { name: 'Hierarchy Board', version: '0.1.0', formatVersion: 1, renderer: 'react', files: {} };
    async function hashTree(dir, prefix = '') { for (const ent of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
        if (ent.isDirectory())
            await hashTree(join(dir, ent.name), prefix + ent.name + '/');
        else
            manifest.files[prefix + ent.name] = createHash('sha256').update(await readFile(join(dir, ent.name))).digest('hex');
    } }
    await hashTree(dist);
    await writeFile(join(dist, 'build-info.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`WEB_BUILD_PASS: React default; ${Object.keys(manifest.files).length} deterministic product files.`);
    return manifest;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    await build();
