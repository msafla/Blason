import { resolve } from 'node:path';
import { canonicalDataDir, ensurePrivateDir } from '../src/server/storage/paths';
import { seedDemo } from './demo-data';

const raw = process.env.BLASON_DATA_DIR ?? resolve('data/demo');
const dataDir = canonicalDataDir(raw);
ensurePrivateDir(dataDir);
await seedDemo(dataDir);
process.stdout.write(`Demo data seeded at ${dataDir}\n`);
