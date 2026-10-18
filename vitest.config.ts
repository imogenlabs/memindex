import path from 'node:path';
import { mkdirSync } from 'node:fs';

mkdirSync(path.resolve('.scratch/auth-tests'), { recursive: true });
process.env.MEMINDEX_DATA_DIR = path.resolve('.scratch/auth-tests/runtime');
process.env.MEMINDEX_TEST_MODE = '1';
export default { cacheDir: '.scratch/vite', test: { include: ['vitest/*.test.ts'], maxWorkers: 1, fileParallelism: false } };
