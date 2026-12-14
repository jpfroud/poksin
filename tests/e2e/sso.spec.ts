import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { expect, test as base, type Page } from '@playwright/test';
import { startProvider } from '../server/oidc-provider.js';

const login = (page: Page) => page.getByRole('link', { name: 'Se connecter avec le SSO' });
const firstName = (page: Page) => page.getByRole('textbox', { name: 'Votre prénom' });

const test = base.extend<{
  autoLogin: boolean;
  provider: Awaited<ReturnType<typeof startProvider>>;
}>({
  autoLogin: [false, { option: true }],
  provider: async ({ page, autoLogin }, use) => {
    const provider = await startProvider();
    const { sso, port } = provider;
    const app = spawn(process.execPath, ['dist/server/main.js'], {
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
        POKSIN_DB: ':memory:',
        POKSIN_SECURE_COOKIES: '0',
        POKSIN_PUBLIC_URL: '',
        POKSIN_ASSET_CACHE: '',
        POKSIN_OIDC_ISSUER: sso.issuer,
        POKSIN_OIDC_CLIENT_ID: sso.clientId,
        POKSIN_OIDC_CLIENT_SECRET: sso.clientSecret,
        POKSIN_OIDC_BASE_URL: sso.baseUrl,
        POKSIN_OIDC_AUTO_LOGIN: autoLogin ? '1' : '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    app.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
    app.stderr.setEncoding('utf8').on('data', (text: string) => (output += text));
    try {
      await expect.poll(() => output).toContain('Poksin écoute sur 127.0.0.1:' + port);
      await use(provider);
    } finally {
      try {
        if (app.exitCode === null && app.signalCode === null) {
          // Fermer le flux navigateur avant de retirer le serveur isolé en mémoire.
          // Comme le test de redémarrage, ne pas déclencher de reconnexion SSE au nettoyage.
          await page.close();
          const exited = once(app, 'exit', { signal: AbortSignal.timeout(5000) });
          app.kill('SIGKILL');
          await exited;
        }
      } finally {
        await provider.close();
      }
    }
  },
});

test('le SSO permet de créer, retrouver et rejoindre une salle depuis une invitation', async ({
  page,
  browser,
  provider,
}) => {
  const { sso, profile } = provider;
  await page.goto(sso.baseUrl);
  profile.fault = 'denied';
  await login(page).click();
  await expect(page.getByRole('alert')).toContainText('La connexion SSO a échoué');
  await expect(firstName(page)).toBeEditable();
  profile.fault = undefined;
  await login(page).click();
  await expect(firstName(page)).toHaveValue('Léa');
  await expect(firstName(page)).not.toBeEditable();
  await page.getByRole('button', { name: 'Créer une salle', exact: true }).click();
  await page.getByRole('button', { name: 'Libre', exact: true }).click();
  const vote = { name: 'Voter 5', exact: true };
  await page.getByRole('button', vote).click();
  await expect(page.getByRole('button', vote)).toHaveAttribute('aria-pressed', 'true');
  const invitation = page.url();

  const other = await browser.newPage();
  try {
    await other.goto(invitation);
    await login(other).click();
    await expect(other).toHaveURL(invitation);
    await expect(other.getByRole('button', vote)).toHaveAttribute('aria-pressed', 'true');
    await expect(other.getByRole('button', { name: 'Révéler les votes' })).toBeEnabled();
    await other.getByRole('button', { name: 'Se déconnecter' }).click();
    await expect(login(other)).toBeVisible();

    profile.sub = randomUUID();
    profile.givenName = 'Yanis';
    await other.goto(invitation);
    await login(other).click();
    await expect(firstName(other)).toHaveValue('Yanis');
    await expect(firstName(other)).not.toBeEditable();
    await other.getByRole('button', { name: 'Rejoindre la salle', exact: true }).click();
    await expect(other.getByText('En direct', { exact: true })).toBeVisible();
    await expect(other.getByRole('button', { name: 'Révéler les votes' })).toHaveCount(0);
    await expect(other.getByRole('button', vote)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('Yanis', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', vote)).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await other.close();
  }
});

test.describe('Connexion SSO automatique', () => {
  test.use({ autoLogin: true });

  test('retrouve le siège sans clic et respecte la déconnexion volontaire', async ({
    page,
    browser,
    provider,
  }) => {
    await page.goto(provider.sso.baseUrl);
    await expect(firstName(page)).toHaveValue('Léa');
    await expect(firstName(page)).not.toBeEditable();
    expect(provider.exchanges).toBe(1);
    await page.reload();
    await expect(firstName(page)).toHaveValue('Léa');
    expect(provider.exchanges).toBe(1);

    await page.getByRole('button', { name: 'Créer une salle', exact: true }).click();
    await page.getByRole('button', { name: 'Libre', exact: true }).click();
    const vote = { name: 'Voter 5', exact: true };
    await page.getByRole('button', vote).click();
    await expect(page.getByRole('button', vote)).toHaveAttribute('aria-pressed', 'true');
    const invitation = page.url();

    const other = await browser.newPage();
    try {
      await other.goto(invitation);
      await expect(other.getByRole('button', vote)).toHaveAttribute('aria-pressed', 'true');
      await expect(other.getByRole('button', { name: 'Révéler les votes' })).toBeEnabled();
      await expect(other).toHaveURL(invitation);
      expect(provider.exchanges).toBe(2);
      await other.getByRole('button', { name: 'Se déconnecter' }).click();
      await expect(login(other)).toBeVisible();
      await other.reload();
      await expect(firstName(other)).toBeEditable();
      await expect(login(other)).toBeVisible();
      expect(provider.exchanges).toBe(2);
      await login(other).click();
      await expect(firstName(other)).toHaveValue('Léa');
      expect(provider.exchanges).toBe(3);
    } finally {
      await other.close();
    }
  });

  test('un refus du fournisseur laisse entrer en invité sans boucle de connexion', async ({
    page,
    provider,
  }) => {
    provider.profile.fault = 'denied';
    let attempts = 0;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin === provider.sso.issuer && url.pathname === '/authorize') attempts++;
    });

    await page.goto(provider.sso.baseUrl);
    await expect(page.getByRole('alert')).toContainText('La connexion SSO a échoué');
    await page.reload();
    await expect(login(page)).toBeVisible();
    await expect(firstName(page)).toBeEditable();
    await firstName(page).fill('Camille');
    await page.getByRole('button', { name: 'Créer une salle', exact: true }).click();
    await expect(page.getByText('En direct', { exact: true })).toBeVisible();
    expect(attempts).toBe(1);
    expect(provider.exchanges).toBe(0);
  });

  test('le lien invité ouvre directement le formulaire sans solliciter le SSO', async ({
    page,
    provider,
  }) => {
    await page.goto(provider.sso.baseUrl + '/?guest=1');
    await expect(firstName(page)).toBeEditable();
    await expect(login(page)).toBeVisible();
    await firstName(page).fill('Lou');
    await page.getByRole('button', { name: 'Créer une salle', exact: true }).click();
    await page.getByRole('button', { name: 'Libre', exact: true }).click();
    const vote = page.getByRole('button', { name: 'Voter 5', exact: true });
    await vote.click();
    await expect(vote).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(vote).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Révéler les votes' })).toBeEnabled();
    expect(provider.exchanges).toBe(0);
  });
});
