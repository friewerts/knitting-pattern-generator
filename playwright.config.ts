import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;
const OIDC_PORT = 4180;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'de-DE',
    trace: 'off',
  },
  webServer: [
    {
      // Ersatz für Logto (Anmeldung mit beliebigem Benutzernamen)
      command: 'node e2e/mock-oidc.ts',
      url: `http://localhost:${OIDC_PORT}/oidc/.well-known/openid-configuration`,
      env: { MOCK_OIDC_PORT: String(OIDC_PORT) },
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      // Echter Maschenwerk-Server: liefert die gebaute App aus und synchronisiert (Datenbank im Speicher)
      command: 'npm run build && node --disable-warning=ExperimentalWarning server/main.ts',
      url: `http://localhost:${PORT}/api/health`,
      env: {
        PORT: String(PORT),
        STATIC_DIR: 'dist',
        DATABASE_PATH: ':memory:',
        LOGTO_ENDPOINT: `http://localhost:${OIDC_PORT}`,
        LOGTO_APP_ID: 'e2e-app',
        LOGTO_API_RESOURCE: `http://localhost:${PORT}/api`,
      },
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
  ],
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
