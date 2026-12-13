import { defineConfig } from '@playwright/test';

const port = Number(process.env.PW_PORT || 4173);
const baseURL = 'http://127.0.0.1:' + port;

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.mjs',
  webServer: {
    command: 'node tests/server.mjs ' + port,
    url: baseURL,
  },
  use: {
    baseURL,
    channel: process.env.PW_CHANNEL,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
});
