/** npm run setup: creates .env with fresh secrets, installs packages and prepares the Python OCR service. Safe to run again. */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ocrDir, python, root } from './paths.mjs';

const windows = process.platform === 'win32';
function run(command, args, cwd = root, quiet = false) {
  const stdio = quiet ? 'ignore' : 'inherit';
  // npm is a .cmd file on Windows, which only starts through the shell.
  return (command === 'npm' ? spawnSync(['npm', ...args].join(' '), { cwd, stdio, shell: true }) : spawnSync(command, args, { cwd, stdio })).status === 0;
}
function need(ok, message) { if (!ok) { console.error(`\nSetup stopped: ${message}`); process.exit(1); } }

console.log('1/4 Settings');
const env = path.join(root, '.env');
if (existsSync(env)) console.log('    .env already exists, so it was left alone');
else {
  copyFileSync(path.join(root, '.env.example'), env);
  let text = readFileSync(env, 'utf8');
  for (const name of ['APP_SECRET', 'OCR_SERVICE_TOKEN']) text = text.replace(new RegExp(`^${name}=$`, 'm'), `${name}=${randomBytes(32).toString('hex')}`);
  writeFileSync(env, text, { mode: 0o600 });
  console.log('    .env created with new random secrets');
}

console.log('2/4 Node packages');
need(run('npm', ['install', '--no-fund', '--no-audit']), 'npm install failed.');

console.log('3/4 Python OCR service');
if (!existsSync(python)) {
  const launchers = windows ? [['py', '-3'], ['python']] : [['python3']];
  const found = launchers.find(([cmd, ...a]) => run(cmd, [...a, '-c', 'import sys, venv; sys.exit(sys.version_info < (3, 11))'], root, true));
  need(found, 'Python 3.11 or later was not found. Install it from python.org and run this again.');
  const [cmd, ...args] = found;
  need(run(cmd, [...args, '-m', 'venv', path.join(ocrDir, '.venv')]), 'The Python environment could not be created.');
}
need(run(python, ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', '-r', 'requirements.txt'], ocrDir), 'The Python packages could not be installed.');
need(run(python, ['download_models.py'], ocrDir), 'The text models could not be downloaded.');

console.log('4/4 Build');
need(run('npm', ['run', 'build']), 'The backend build failed.');
const web = path.join(root, '../frontend');
if (existsSync(web)) need(run('npm', ['install', '--no-fund', '--no-audit'], web) && run('npm', ['run', 'build'], web), 'The frontend build failed.');

console.log(`
Setup finished. Next:
  1. Make sure MongoDB is running (MONGODB_URI in backend/.env).
  2. Set ADMIN_EMAIL and ADMIN_PASSWORD in backend/.env for the first login.
  3. Start everything:        npm start        then open http://localhost:4000`);
