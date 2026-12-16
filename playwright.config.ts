import path from 'node:path';
import { defineConfig } from '@playwright/test';

const e2eDataDir = path.resolve('.e2e-data');

export default defineConfig({
	testDir: './tests/e2e',
	timeout: 180_000,
	expect: { timeout: 12_000 },
	fullyParallel: false,
	workers: 1,
	reporter: [['list']],
	use: {
		baseURL: 'http://localhost:5173',
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
		viewport: { width: 1366, height: 900 }
	},
	projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
	webServer: {
		command: 'npm run dev',
		url: 'http://localhost:5173/setup',
		reuseExistingServer: false,
		timeout: 120_000,
		env: {
			DATA_DIR: e2eDataDir,
			PUBLIC_ORIGIN: 'http://localhost:5173',
			TRUSTED_PROXIES: '',
			NODE_ENV: 'development'
		}
	}
});
