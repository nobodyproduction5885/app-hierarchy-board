import { cp, readFile, realpath, rm, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';

/** Copy the frozen, installed production tree; never install or fetch during packaging. */
export async function copyRuntimeDependencies(root, resources) {
    const lockBytes = await readFile(join(root, 'package-lock.json'));
    const lock = JSON.parse(lockBytes);
    if (lock.lockfileVersion !== 3) throw new Error('A reviewed v3 npm lockfile is required.');
    const sourceRoot = await realpath(join(root, 'node_modules'));
    const destination = resolve(resources, 'node_modules');
    if (!destination.startsWith(resolve(root, 'src-tauri', 'resources') + sep))
        throw new Error('Runtime dependencies must stay inside prepared desktop resources.');
    const packages = [];
    for (const [path, entry] of Object.entries(lock.packages).sort(([a], [b]) => a.localeCompare(b, 'en'))) {
        if (!path || entry.dev) continue;
        if (!path.startsWith('node_modules/') || path.split('/').some(part => part === '..') || entry.link)
            throw new Error('Unexpected runtime dependency location.');
        const source = resolve(root, path);
        let actual;
        try { actual = await realpath(source); }
        catch (error) { if (error.code === 'ENOENT' && entry.optional) continue; throw error; }
        if (!actual.startsWith(sourceRoot + sep)) throw new Error('Runtime dependency leaves the installed tree.');
        const pkg = JSON.parse(await readFile(join(actual, 'package.json'), 'utf8'));
        if (pkg.version !== entry.version) throw new Error('Installed runtime dependency differs from the lockfile.');
        packages.push({ path, name: pkg.name, version: pkg.version, source: actual });
    }
    // Validate every source before replacing this one generated destination.
    await rm(destination, { recursive: true, force: true });
    await mkdir(destination, { recursive: true });
    for (const pkg of packages) {
        // The packaged sidecar uses the SDK library. Its runnable tutorials and
        // their source maps add unused files with long paths to the NSIS input.
        const sdkExamples = pkg.name === '@modelcontextprotocol/sdk'
            ? [join(pkg.source, 'dist', 'esm', 'examples'), join(pkg.source, 'dist', 'cjs', 'examples')]
            : [];
        await cp(pkg.source, join(resources, pkg.path), {
            recursive: true,
            filter: path => !sdkExamples.includes(path) &&
                (path === pkg.source || !path.slice(pkg.source.length + 1).split(sep).includes('node_modules'))
        });
    }
    const manifest = { lockfileSha256: createHash('sha256').update(lockBytes).digest('hex'),
        packages: packages.map(({ path, name, version }) => ({ path, name, version })) };
    await writeFile(join(resources, 'runtime-dependencies.json'), JSON.stringify(manifest, null, 2) + '\n');
    return manifest;
}
