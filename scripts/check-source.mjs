import { readdir, readFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let checked = 0;
async function walk(folder) { for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory())
        await walk(path);
    else if (entry.name.endsWith('.mjs')) {
        const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8', timeout: 10000 });
        if (result.status !== 0)
            throw new Error(`${path}\n${result.stderr || result.error}`);
        checked++;
    }
    else if (entry.name.endsWith('.json'))
        JSON.parse(await readFile(path, 'utf8'));
} }
try {
    for (const folder of ['src', 'react', 'packages', 'runtime', 'scripts', 'tests', 'examples'])
        await walk(join(root, folder));
    console.log(`SOURCE_CHECK_PASS: ${checked} JavaScript modules parsed; source JSON parsed.`);
}
catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
