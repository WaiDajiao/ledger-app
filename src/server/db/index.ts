import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { config } from '../config.js';
import { migrations } from './migrations.js';
import { nowIso } from '../lib/time.js';

let database: DatabaseSync | null = null;

export function db(): DatabaseSync {
  if (!database) throw new Error('Database not initialized');
  return database;
}

export function openDatabase(): DatabaseSync {
  if (database) return database;
  const exists = fs.existsSync(config.databaseFile);
  database = new DatabaseSync(config.databaseFile);
  database.exec('PRAGMA journal_mode = WAL;');
  database.exec('PRAGMA foreign_keys = ON;');
  database.exec('PRAGMA busy_timeout = 5000;');
  database.exec('PRAGMA synchronous = NORMAL;');
  migrate(database);
  if (!exists) {
    fs.mkdirSync(config.backupsDir, { recursive: true });
  }
  return database;
}

function migrate(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
  for (const migration of migrations) {
    const row = database.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(migration.version);
    if (row) continue;
    const checksum = simpleChecksum(migration.sql);
    database.exec('BEGIN');
    try {
      database.exec(migration.sql);
      database.prepare(
        'INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)'
      ).run(migration.version, migration.name, checksum, nowIso());
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
}

function simpleChecksum(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function closeDatabase(): void {
  database?.close();
  database = null;
}
