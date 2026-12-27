import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { build, root } from './build.mjs';
const syntax = spawnSync(process.execPath, [join(root, 'scripts', 'check-source.mjs')], { cwd: root, stdio: 'inherit' });
if (syntax.status !== 0)
    process.exit(syntax.status || 1);
const tests = (await readdir(join(root, 'tests'))).filter(name => name.endsWith('.test.mjs')).map(name => join(root, 'tests', name));
const result = spawnSync(process.execPath, ['--test', ...tests], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) {
    process.exitCode = result.status || 1;
}
else {
    await build();
    console.log('VERIFY_PASS: unit, runtime and MCP protocol checks passed; web distribution built. Native Windows acceptance is a separate gate.');
}
