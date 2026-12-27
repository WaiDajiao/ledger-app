import { buildApp } from './app.js';
import { config } from './config.js';
import { closeDatabase, openDatabase } from './db/index.js';
import { ensureDefaultPeople } from './db/seed.js';

async function main() {
  openDatabase();
  ensureDefaultPeople();
  const app = await buildApp();

  const close = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    closeDatabase();
    process.exit(0);
  };
  process.once('SIGINT', () => void close('SIGINT'));
  process.once('SIGTERM', () => void close('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
  app.log.info({ dataDir: config.dataDir, url: `http://${config.host}:${config.port}` }, 'ledger ready');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
