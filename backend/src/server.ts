import http from 'node:http';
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

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    clearInterval(timer);
    server.close();
    // Unfinished jobs are picked up again after a restart.
    await Promise.race([ocrQueue.stop(), new Promise((resolve) => setTimeout(resolve, 10_000))]);
    await mongoose.disconnect();
    process.exit(0);
  });
}
