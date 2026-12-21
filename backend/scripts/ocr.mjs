/** npm run ocr: starts the OCR service. npm run test:ocr: runs its tests. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ocrDir, python, root } from './paths.mjs';

if (!existsSync(python)) {
  console.error('The OCR service is not installed yet. Run: npm run setup');
  process.exit(1);
}
if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
const url = new URL(process.env.OCR_URL || 'http://127.0.0.1:8001');
const args = process.argv[2] === 'test' ? ['-m', 'pytest', '-q', ...process.argv.slice(3)] : ['-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', url.port || '8001'];
const child = spawn(python, args, { cwd: ocrDir, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 1));
