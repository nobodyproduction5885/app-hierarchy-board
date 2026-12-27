import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkspace, validateWorkspace } from '../service/workspace.mjs';

const existingOnly = Symbol('existing workspace maintenance');
const workspaceTable = 'CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL)';
const normalizedSql = sql => sql?.replace(/\s+/g, '').toLowerCase();

function assertExistingSchema(db) {
    const objects = db.prepare('SELECT type, name, sql FROM sqlite_schema').all();
    if (db.prepare('PRAGMA user_version').get().user_version !== 1 ||
        db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal' ||
        objects.length !== 1 || objects[0].type !== 'table' || objects[0].name !== 'workspace' ||
        normalizedSql(objects[0].sql) !== normalizedSql(workspaceTable)) {
        throw new Error('Unsupported existing workspace schema');
    }
}
export class SQLiteStore {
    static openExisting(path) {
        return new SQLiteStore(dirname(path), existingOnly, path);
    }

    constructor(directory, admission, path) {
        this.existingOnly = admission === existingOnly;
        if (this.existingOnly) {
            this.directory = directory;
            this.path = path;
            // SQLite enforces existing-only at open, even if the pathname
            // disappears after review. Acquire exclusive mode before any read.
            const uri = pathToFileURL(path);
            uri.searchParams.set('mode', 'rw');
            this.database = new DatabaseSync(uri.href);
            try {
                const mode = this.database.prepare('PRAGMA locking_mode=EXCLUSIVE').get().locking_mode;
                if (mode !== 'exclusive') throw new Error('Exclusive workspace admission required');
                this.database.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL');
            } catch (error) { this.database.close(); throw error; }
            return;
        }
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        this.directory = directory;
        this.path = join(directory, 'workspace.sqlite');
        this.database = new DatabaseSync(this.path);
        try {
            chmodSync(this.path, 0o600);
        }
        catch { /* Windows uses inherited account ACLs. */ }
        const version = this.database.prepare('PRAGMA user_version').get().user_version;
        if (version > 1) {
            this.database.close();
            throw new Error(`Workspace database version ${version} is newer than this app. It was not modified.`);
        }
        this.database.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
        if (version === 0)
            this.database.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL); PRAGMA user_version=1; COMMIT;');
        const row = this.database.prepare('SELECT payload FROM workspace WHERE id=1').get();
        if (row)
            validateWorkspace(JSON.parse(row.payload));
    }
    transact(fn) {
        this.database.exec('BEGIN IMMEDIATE');
        try {
            if (this.existingOnly) assertExistingSchema(this.database);
            const row = this.database.prepare('SELECT payload FROM workspace WHERE id=1').get();
            if (this.existingOnly && (typeof row?.payload !== 'string' ||
                Buffer.byteLength(row.payload) > 256 * 1024 * 1024)) throw new Error('Existing workspace row required');
            const current = row ? validateWorkspace(JSON.parse(row.payload)) : createWorkspace();
            const next = fn(current, row?.payload);
            if (next.mutated || !row)
                this.database.prepare('INSERT INTO workspace(id,payload) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(JSON.stringify(next.workspace));
            this.database.exec('COMMIT');
            return next.result;
        }
        catch (error) {
            this.database.exec('ROLLBACK');
            throw error;
        }
    }
    backup() { const directory = join(this.directory, 'backups'); mkdirSync(directory, { recursive: true, mode: 0o700 }); const filename = join(directory, `workspace-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`); this.database.prepare('VACUUM INTO ?').run(filename); try {
        chmodSync(filename, 0o600);
    }
    catch { } return { path: filename }; }
    close() { this.database.close(); }
}
