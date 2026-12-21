import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.TRIPTAB_LAYOUT_URL || 'http://127.0.0.1:8787';
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseURL).hostname)) {
  throw new Error('Layout tests require a local preview because API responses are fixtures.');
}

const mobileSpec = 'mobile-webkit.spec.ts';
const offlineSpec = 'offline-cold-start.spec.ts';
const chromium = {
  browserName: 'chromium' as const,
  launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
};

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  fullyParallel: true,
  workers: 2,
  retries: 0,
  use: { baseURL, serviceWorkers: 'block', trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', testIgnore: [offlineSpec, mobileSpec], use: chromium },
    { name: 'webkit', testIgnore: [offlineSpec, mobileSpec], use: { browserName: 'webkit' } },
    { name: 'mobile-webkit', testMatch: mobileSpec, use: { ...devices['iPhone 15'], browserName: 'webkit' } },
    { name: 'offline-chromium', testMatch: offlineSpec, use: { ...chromium, serviceWorkers: 'allow' } },
    { name: 'offline-webkit', testMatch: offlineSpec, use: { browserName: 'webkit', serviceWorkers: 'allow' } },
  ],
  webServer: process.env.TRIPTAB_LAYOUT_URL ? undefined : {
    command: 'npm start -- --port 8787',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
