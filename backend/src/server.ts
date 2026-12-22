import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { createFirstAdmin } from './auth/service.js';
import { config } from './config.js';
import { connect, upgradeData } from './db/models.js';
import { logger } from './lib/logger.js';
import { ocrQueue } from './services/queues.js';
import { processScan, recoverInterrupted } from './services/scans.js';

try {
  await connect(config.MONGODB_URI);
  await upgradeData();
} catch (error) {
  logger.fatal(`MongoDB could not be reached: ${(error as Error).message}`);
  process.exit(1);
}
const firstAdmin = await createFirstAdmin();
if (firstAdmin === 'missing') logger.warn('There is no admin user yet. Set ADMIN_EMAIL and ADMIN_PASSWORD, then start again.');
if (firstAdmin === 'created') logger.info('The first admin was created from ADMIN_EMAIL and ADMIN_PASSWORD.');

ocrQueue.start(processScan);
const recover = () => recoverInterrupted().catch((err) => logger.error({ err }, 'Recovery failed'));
await recover();
const timer = setInterval(recover, 60_000);

const server = http.createServer(createApp());
server.on('error', (error) => { logger.fatal(error.message); process.exit(1); });
server.listen(config.PORT, config.HOST, () => logger.info(`CardCapture is listening on http://${config.HOST}:${config.PORT}`));

// Browsers only open the camera on https pages (or localhost). This lets a phone on the same Wi-Fi use it while testing.
let secure: https.Server | undefined;
if (config.HTTPS_PORT) {
  const dir = path.join(config.STORAGE_DIR, 'local-https');
  if (existsSync(path.join(dir, 'cert.pem'))) {
    secure = https.createServer({ key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) }, createApp());
    secure.on('error', (error) => logger.error(`The https address could not start: ${error.message}`));
    secure.listen(config.HTTPS_PORT, config.HOST, () => logger.info(`Also on https://${config.HOST}:${config.HTTPS_PORT} (for the camera on phones)`));
  } else {
    logger.warn(`HTTPS_PORT is set but there is no certificate in ${dir}. See docs/TESTING.md.`);
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    clearInterval(timer);
    server.close();
    secure?.close();
    // Unfinished jobs are picked up again after a restart.
    await Promise.race([ocrQueue.stop(), new Promise((resolve) => setTimeout(resolve, 10_000))]);
    await mongoose.disconnect();
    process.exit(0);
  });
}
