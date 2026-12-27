import { db } from '../db/index.js';

export function withTransaction<T>(work: () => T): T {
  const database = db();
  database.exec('BEGIN');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
