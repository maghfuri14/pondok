import { createApp } from './app';
import { checkDatabase } from './db';
import { config } from './config';

async function main(): Promise<void> {
  await checkDatabase();
  const app = createApp();
  // Bind localhost saja; reverse proxy Nginx di STB yang expose :80/:443. Jangan expose API ke internet.
  const server = app.listen(config.port, '127.0.0.1', () => {
    console.log(`API Pondok Al Hidayah berjalan di http://127.0.0.1:${config.port}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('Gagal menjalankan server:', error);
  process.exit(1);
});
