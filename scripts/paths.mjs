import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ocrDir = path.join(root, 'backend', 'python-ocr');
export const python = path.join(ocrDir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
