import { test, expect, type Browser, type Page } from '@playwright/test';
import { cellPoint } from './helpers';

async function signedInPage(browser: Browser, username: string): Promise<Page> {
  const context = await browser.newContext({ locale: 'de-DE', viewport: { width: 1366, height: 860 } });
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('button', { name: 'Anmelden' }).click();
  // Anmeldeseite des (Test-)Login-Dienstes
  await page.getByLabel('Benutzername').fill(username);
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page).toHaveURL(/\/#\/$/);
  await expect(page.getByText(`Angemeldet als Test ${username}`)).toBeVisible();
  await expect(page.getByRole('button', { name: `Konto: Test ${username}` })).toBeVisible();
  return page;
}

/** Abgleich auslösen und warten, bis er fertig ist. */
async function syncNow(page: Page, username: string) {
  const account = page.getByRole('button', { name: `Konto: Test ${username}` });
  await account.click();
  await page.getByRole('menuitem', { name: 'Jetzt synchronisieren' }).click();
  await account.click();
  await expect(page.locator('.account-status')).toContainText('Synchronisiert gerade eben');
  await page.keyboard.press('Escape');
}

test.describe('Anmeldung und Synchronisierung', () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'desktop', 'einmal genügt');
  });

  test('Muster und Strickfortschritt erscheinen auf dem zweiten Gerät', async ({ browser }) => {
    const user = `anna${Date.now()}`;
    const a = await signedInPage(browser, user);

    // Gerät A: Muster anlegen und eine Masche färben
    await a.getByRole('button', { name: /Leeres Muster/ }).click();
    await a.getByRole('button', { name: '10×10', exact: true }).click();
    await a.getByRole('button', { name: 'Erstellen' }).click();
    await a.getByRole('textbox', { name: 'Name des Musters' }).fill('Sync-Mütze');
    await a.keyboard.press('Enter');
    const p = await cellPoint(a, 2, 2);
    await a.mouse.click(p.x, p.y);
    await expect(a.getByText('Gespeichert')).toBeVisible();
    await a.getByRole('button', { name: 'Zur Übersicht' }).click();
    await expect(a.locator('.chart-card').filter({ hasText: 'Sync-Mütze' })).toBeVisible();
    await expect(a.getByText(/mit deinem Konto synchronisiert/)).toBeVisible();
    await syncNow(a, user);

    // Gerät B: nach der Anmeldung ist das Muster da
    const b = await signedInPage(browser, user);
    await expect(b.locator('.chart-card').filter({ hasText: 'Sync-Mütze' })).toBeVisible();

    // Gerät A öffnet das Muster, Gerät B strickt zwei Reihen
    await a.locator('.chart-card').filter({ hasText: 'Sync-Mütze' }).locator('.chart-card-open').click();
    await expect(a.locator('.canvas-wrap canvas')).toBeVisible();
    await b.locator('.chart-card').filter({ hasText: 'Sync-Mütze' }).locator('.chart-card-open').click();
    await b.getByRole('button', { name: 'Strickmodus' }).click();
    await b.getByRole('button', { name: 'Nächste' }).click();
    await b.getByRole('button', { name: 'Nächste' }).click();
    await expect(b.getByText('Reihe 3 von 10')).toBeVisible();
    await b.getByRole('button', { name: 'Strickmodus beenden' }).click();
    await b.getByRole('button', { name: 'Zur Übersicht' }).click();
    await syncNow(b, user);

    // A holt beim Start (und regelmäßig) ab
    await a.reload();
    await a.getByRole('button', { name: 'Strickmodus' }).click();
    await expect(a.getByText('Reihe 3 von 10')).toBeVisible();

    // Live: B strickt weiter, A (Strickmodus offen) übernimmt beim nächsten Abgleich
    await b.locator('.chart-card').filter({ hasText: 'Sync-Mütze' }).locator('.chart-card-open').click();
    await b.getByRole('button', { name: 'Strickmodus' }).click();
    await b.getByRole('button', { name: 'Nächste' }).click();
    await b.getByRole('button', { name: 'Nächste' }).click();
    await expect(b.getByText('Reihe 5 von 10')).toBeVisible();
    await b.getByRole('button', { name: 'Strickmodus beenden' }).click();
    await b.getByRole('button', { name: 'Zur Übersicht' }).click();
    await syncNow(b, user);
    // Abgleich anstoßen (wie beim Wiederherstellen der Verbindung)
    await a.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(a.getByText('Reihe 5 von 10')).toBeVisible();
    await a.getByRole('button', { name: 'Strickmodus beenden' }).click();

    // B benennt um, A hat das Muster offen (ohne ungespeicherte Änderungen) → wird übernommen
    await b.getByRole('button', { name: 'Optionen für „Sync-Mütze“' }).click();
    await b.getByRole('menuitem', { name: 'Umbenennen' }).click();
    await b.getByRole('textbox', { name: 'Neuer Name' }).fill('Sync-Mütze blau');
    await b.getByRole('button', { name: 'Übernehmen' }).click();
    await syncNow(b, user);
    await a.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(a.getByText('Von einem anderen Gerät aktualisiert')).toBeVisible();
    await expect(a.getByRole('textbox', { name: 'Name des Musters' })).toHaveValue('Sync-Mütze blau');

    // A ändert den Namen im offenen Editor → B (Übersicht) sieht ihn nach dem Abgleich
    await a.getByRole('textbox', { name: 'Name des Musters' }).fill('Sync-Mütze rot');
    await a.keyboard.press('Enter');
    await expect(a.getByText('Gespeichert')).toBeVisible();
    // A lädt die Änderung von selbst hoch (kurz nach dem Speichern), B holt sie ab
    await expect(async () => {
      await syncNow(b, user);
      await expect(b.locator('.chart-card').filter({ hasText: 'Sync-Mütze rot' })).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 15_000 });

    // Abmelden mit Entfernen der lokalen Muster
    await b.getByRole('button', { name: `Konto: Test ${user}` }).click();
    await b.getByRole('menuitem', { name: 'Abmelden' }).click();
    await b.getByRole('switch', { name: /Muster auch von diesem Gerät entfernen/ }).check();
    await b.getByRole('dialog').getByRole('button', { name: 'Abmelden' }).click();
    await expect(b.getByRole('button', { name: 'Anmelden' })).toBeVisible();
    await expect(b.locator('.chart-card')).toHaveCount(0);

    // Erneut anmelden → Muster kommen aus dem Konto zurück
    await b.getByRole('button', { name: 'Anmelden' }).click();
    await b.getByLabel('Benutzername').fill(user);
    await b.getByRole('button', { name: 'Weiter' }).click();
    await expect(b.locator('.chart-card').filter({ hasText: 'Sync-Mütze rot' })).toBeVisible();

    await a.context().close();
    await b.context().close();
  });

  test('ein anderes Konto sieht die Muster nicht', async ({ browser }) => {
    const owner = `berta${Date.now()}`;
    const a = await signedInPage(browser, owner);
    await a.getByRole('button', { name: /Leeres Muster/ }).click();
    await a.getByRole('button', { name: 'Erstellen' }).click();
    await a.getByRole('textbox', { name: 'Name des Musters' }).fill('Privat');
    await a.keyboard.press('Enter');
    await expect(a.getByText('Gespeichert')).toBeVisible();
    await a.getByRole('button', { name: 'Zur Übersicht' }).click();
    await syncNow(a, owner);

    const other = await signedInPage(browser, `clara${Date.now()}`);
    await expect(other.getByText('Noch keine Muster gespeichert.', { exact: false })).toBeVisible();
    await a.context().close();
    await other.context().close();
  });
});
