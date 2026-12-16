import fs from 'node:fs';
import path from 'node:path';

fs.rmSync(path.resolve('.e2e-data'), { recursive: true, force: true });
console.log('Cleaned .e2e-data');
