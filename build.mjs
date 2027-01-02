import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('dist');
cpSync('site', 'dist', { recursive: true, errorOnExist: true, force: false });
