import { constants } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { previewImport } from '../packages/core/import.mjs';
import { counts, fail, LIMITS } from '../packages/core/model.mjs';
import { previewRepositoryCrosswalk } from '../packages/core/repository-crosswalk.mjs';
const [command, file, ...args] = process.argv.slice(2);
try {
    if (command === 'preview-repositories') {
        if (!file || args.length !== 4 || args[2] !== '--definitions' ||
            [file, args[0], args[1], args[3]].some(value => !value || value.startsWith('--')))
            throw new Error('Usage: node runtime/cli.mjs preview-repositories board.json plan.json query.json --definitions org-variables.v1.json');
        const readText = async path => {
            if (!(await lstat(path)).isFile()) fail('CROSSWALK_INPUT_FILE', 'Preview input must be a regular JSON file, not a link or special file.');
            // O_NONBLOCK prevents a POSIX FIFO substitution from blocking open
            // before the descriptor's independent regular-file check.
            const flags = process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NONBLOCK;
            const handle = await open(path, flags);
            try {
                const stat = await handle.stat();
                if (!stat.isFile()) fail('CROSSWALK_INPUT_FILE', 'Preview input must be a regular JSON file.');
                if (stat.size > LIMITS.bytes) fail('SIZE_LIMIT', 'Preview input exceeds the 4 MiB byte limit.');
                // The bounded read also handles a file growing after stat(). The
                // same captured bytes are decoded, checked and hashed by the core.
                const buffer = Buffer.alloc(LIMITS.bytes + 1);
                let length = 0;
                while (length < buffer.length) {
                    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
                    if (!bytesRead) break;
                    length += bytesRead;
                }
                if (length > LIMITS.bytes) fail('SIZE_LIMIT', 'Preview input exceeds the 4 MiB byte limit.');
                return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, length));
            }
            finally { await handle.close(); }
        };
        const [boardText, planText, sourceText, definitionsText] = await Promise.all([file, args[0], args[1], args[3]].map(readText));
        const result = await previewRepositoryCrosswalk({ boardText, planText, sourceText, definitionsText });
        console.log(JSON.stringify(result, null, 2));
        if (!result.candidateAvailable) process.exitCode = 2;
    }
    else {
        if (command !== 'validate' || !file)
            throw new Error('Usage: node runtime/cli.mjs validate data.json [--schema schema.json] [--kind auto|flat|nested]; or preview-repositories board.json plan.json query.json --definitions org-variables.v1.json');
        const opt = name => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
        const schema = opt('--schema');
        const result = previewImport(await readFile(file, 'utf8'), { kind: opt('--kind') || 'auto' }, schema ? await readFile(schema, 'utf8') : '');
        console.log(JSON.stringify({ ok: true, kind: result.kind, summary: result.summary, counts: result.board ? counts(result.board) : undefined, warnings: result.warnings }, null, 2));
    }
}
catch (error) {
    console.error(JSON.stringify({ ok: false, code: error.code || 'CLI_ERROR', message: error.message }));
    process.exitCode = 1;
}
