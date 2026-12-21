import { defineConfig } from 'vitest/config';

/** Everything runs twice: with photos in a folder, and with photos in MongoDB. */
const project = (name: 'folder' | 'database') => ({
  test: {
    name, include: ['tests/**/*.test.ts'], fileParallelism: false, testTimeout: 20_000, hookTimeout: 30_000, sequence: { groupOrder: name === 'folder' ? 0 : 1 },
    env: {
      NODE_ENV: 'test', APP_SECRET: 'test-secret-test-secret-test-secret-1234', PHOTO_STORAGE: name, STORAGE_DIR: 'storage/test', OCR_URL: 'http://127.0.0.1:18001',
      MONGODB_URI: process.env.TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/cardcapture_test',
    },
  },
});

export default defineConfig({ test: { projects: [project('folder'), project('database')] } });
