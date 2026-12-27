import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { copyRuntimeDependencies } from '../scripts/copy-runtime-dependencies.mjs';

test('desktop packaging copies the locked production tree, removes stale dependencies, and refuses drift before replacement', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hierarchy-package-'));
    const resources = join(root, 'src-tauri/resources');
    const lock = { lockfileVersion: 3, packages: {
        '': { dependencies: { '@modelcontextprotocol/sdk': '1.32.0' } },
        'node_modules/@modelcontextprotocol/sdk': { version: '1.32.0' },
        'node_modules/fixture-runtime': { version: '1.0.0' },
        'node_modules/dev-only': { version: '1.0.0', dev: true }
    } };
    try {
        for (const path of Object.keys(lock.packages).filter(Boolean)) {
            await mkdir(join(root, path), { recursive: true });
            await writeFile(join(root, path, 'package.json'), JSON.stringify({ name: path.slice('node_modules/'.length), version: lock.packages[path].version }));
            await writeFile(join(root, path, 'LICENSE'), 'fixture license');
        }
        const sdk = 'node_modules/@modelcontextprotocol/sdk';
        const libraryFiles = [
            `${sdk}/dist/esm/server/index.js`, `${sdk}/dist/cjs/server/index.js`,
            'node_modules/fixture-runtime/dist/esm/examples/data.json'
        ];
        const sdkExamples = [
            `${sdk}/dist/esm/examples/server/sample.js`, `${sdk}/dist/cjs/examples/client/sample.js`
        ];
        for (const path of [...libraryFiles, ...sdkExamples]) {
            await mkdir(dirname(join(root, path)), { recursive: true });
            await writeFile(join(root, path), path);
        }
        await writeFile(join(root, 'package-lock.json'), JSON.stringify(lock));
        await mkdir(join(resources, 'node_modules/stale'), { recursive: true });
        const manifest = await copyRuntimeDependencies(root, resources);
        assert.deepEqual(manifest.packages.map(p => p.name), ['@modelcontextprotocol/sdk', 'fixture-runtime']);
        await assert.rejects(access(join(resources, 'node_modules/stale')));
        await assert.rejects(access(join(resources, 'node_modules/dev-only')));
        assert.equal(await readFile(join(resources, 'node_modules/fixture-runtime/LICENSE'), 'utf8'), 'fixture license');
        for (const path of libraryFiles)
            assert.equal(await readFile(join(resources, path), 'utf8'), path);
        for (const path of sdkExamples)
            await assert.rejects(access(join(resources, path)), { code: 'ENOENT' });
        assert.equal(await readFile(join(resources, sdk, 'LICENSE'), 'utf8'), 'fixture license');
        const before = await readFile(join(resources, 'runtime-dependencies.json'), 'utf8');
        await writeFile(join(root, 'node_modules/fixture-runtime/package.json'), JSON.stringify({ name: 'fixture-runtime', version: '2.0.0' }));
        await assert.rejects(copyRuntimeDependencies(root, resources), /differs from the lockfile/);
        assert.equal(await readFile(join(resources, 'runtime-dependencies.json'), 'utf8'), before);
        await assert.rejects(copyRuntimeDependencies(root, join(root, 'elsewhere')), /inside prepared desktop resources/);
    }
    finally { await rm(root, { recursive: true, force: true }); }
});
