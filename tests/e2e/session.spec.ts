import { expect, test, type Page } from '@playwright/test';

async function createRoom(page: Page, name: string) {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Votre prénom' }).fill(name);
  await page.getByRole('button', { name: 'Créer une salle', exact: true }).click();
  await expect(page).toHaveURL(/\/salle\/[\w-]+$/);
  return { roomUrl: page.url(), apiUrl: `/api/rooms/${page.url().split('/').at(-1)}` };
}

async function addTicket(page: Page, title: string, reference: string) {
  await page.getByRole('button', { name: 'Ajouter un ticket', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Titre du ticket' }).fill(title);
  await dialog
    .getByRole('textbox', { name: 'Référence (facultative)', exact: true })
    .fill(reference);
  await dialog.getByRole('button', { name: 'Ajouter à la file', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function revealAndSave(page: Page, value: string, note?: string) {
  await page.getByRole('button', { name: 'Révéler les votes' }).click();
  await page.getByLabel('Estimation retenue').fill(value);
  if (note) await page.getByRole('textbox', { name: 'Note (facultative)' }).fill(note);
  await page.getByRole('button', { name: 'Enregistrer l’estimation' }).click();
}

test('deux participants estiment dans les deux modes et enrichissent la file en cours de vote', async ({
  page,
  browser,
}) => {
  const { roomUrl, apiUrl } = await createRoom(page, 'Maëlle');
  const firstTitle = 'Confirmer une invitation';
  const addedTitle = 'Relancer une invitation expirée';
  await addTicket(page, firstTitle, 'POK-10');

  const guestContext = await browser.newContext();
  try {
    const guest = await guestContext.newPage();
    await guest.goto(roomUrl);
    await guest.getByRole('textbox', { name: 'Votre prénom' }).fill('Noé');
    await guest.getByRole('button', { name: 'Rejoindre la salle' }).click();
    await expect(guest.getByTestId('round-title')).toHaveText(firstTitle);
    await guest.getByRole('button', { name: 'Voter 5', exact: true }).click();
    await expect(guest.getByRole('button', { name: 'Voter 5', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const state = await (await page.request.get(apiUrl)).json();
    const participant = state.participants.find(
      (person: { name: string }) => person.name === 'Noé',
    );
    expect(participant.voted).toBe(true);
    expect(participant).not.toHaveProperty('vote');
    expect(state.round.phase).toBe('voting');
    await expect(page.getByText('A voté', { exact: true })).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Révéler les votes' })).toHaveCount(0);
    const forbidden = await guest.request.post(`${apiUrl}/actions`, {
      data: { type: 'reveal', roundId: state.round.id },
    });
    expect(forbidden.status()).toBe(403);

    await addTicket(page, addedTitle, 'POK-11');
    await expect(guest.getByTestId('round-title')).toHaveText(firstTitle);
    await expect(guest.getByRole('button', { name: 'Voter 5', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.getByRole('button', { name: 'Libre', exact: true }).click();
    await expect(guest.getByRole('button', { name: 'Libre', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: 'Voter 3', exact: true }).click();
    const note = 'Effort discuté pendant la revue.';
    await revealAndSave(page, '3', note);

    await page.getByRole('button', { name: 'Tickets', exact: true }).click();
    await expect(guest.getByTestId('round-title')).toHaveText(firstTitle);
    await guest.reload();
    await expect(guest.getByRole('button', { name: 'Voter 5', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await revealAndSave(page, '5');
    const settled = await (await guest.request.get(apiUrl)).json();
    const revealed = settled.participants.find((person: { name: string }) => person.name === 'Noé');
    expect(revealed.vote).toBe('5');
    expect(settled.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: 'free', ticketId: null, estimate: '3', note }),
        expect.objectContaining({ mode: 'tickets', title: firstTitle, estimate: '5' }),
      ]),
    );
    await page.getByRole('button', { name: 'Manche suivante' }).click();
    await expect(guest.getByTestId('round-title')).toHaveText(addedTitle);
  } finally {
    await guestContext.close();
  }
});

test('un vote libre reste privé et une estimation hors jeu peut être retenue', async ({
  page,
  browser,
}) => {
  const { roomUrl, apiUrl } = await createRoom(page, 'Aude');
  const custom = 'Plus de douze jours';
  const save = page.getByRole('button', { name: 'Enregistrer l’estimation' });
  await addTicket(page, 'Valider le devis', 'POK-12');
  const guest = await browser.newPage({ viewport: { width: 320, height: 844 } });
  try {
    await guest.goto(roomUrl);
    await guest.getByRole('textbox', { name: 'Votre prénom' }).fill('Léon');
    await guest.getByRole('button', { name: 'Rejoindre la salle' }).click();
    const field = guest.getByRole('textbox', { name: 'Valeur libre' });
    const submit = guest.getByRole('button', { name: 'Voter', exact: true });
    const withdraw = guest.getByRole('button', { name: /Retirer mon vote/ });
    await field.fill('   ');
    await expect(submit).toBeDisabled();
    await field.fill('  2,5  ');
    await field.press('Enter');
    await expect(withdraw).toHaveText('2,5');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('');
    await expect(page.getByText('A voté', { exact: true })).toBeVisible();
    const state = await (await page.request.get(apiUrl)).json();
    expect(state.round.myCustomVote).toBeNull();
    expect(JSON.stringify(state)).not.toContain('2,5');

    await field.fill('3,75');
    await page.getByRole('button', { name: 'Libre', exact: true }).click();
    await expect(guest.getByTestId('round-title')).toHaveText('Estimation libre');
    await expect(field).toHaveValue('');
    await field.fill('XL');
    await submit.click();
    await expect(withdraw).toHaveText('XL');
    await withdraw.click();
    await expect(withdraw).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Révéler les votes' })).toBeDisabled();

    await page.getByRole('button', { name: 'Tickets', exact: true }).click();
    await expect(withdraw).toHaveText('2,5');
    await expect(field).toHaveValue('3,75');
    await field.press('Enter');
    await expect(withdraw).toHaveText('3,75');
    await guest.reload();
    await expect(withdraw).toHaveText('3,75');
    const card = guest.getByRole('button', { name: 'Voter 5', exact: true });
    await card.click();
    await expect(card).toHaveAttribute('aria-pressed', 'true');
    await expect(withdraw).toHaveCount(0);
    await field.fill(custom);
    await submit.click();
    await expect(withdraw).toHaveText(custom);
    await expect(card).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText(custom)).toHaveCount(0);
    expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );

    await page.getByRole('button', { name: 'Révéler les votes' }).click();
    await expect(page.getByText(`Vote révélé : ${custom}`)).toBeVisible();
    await expect(guest.getByText(`Vote révélé : ${custom}`)).toBeVisible();
    await expect(field).toHaveCount(0);
    const estimate = page.getByLabel('Estimation retenue');
    await expect(estimate).toHaveAttribute('list', 'estimate-options');
    await expect(page.locator('#estimate-options option[value="5"]')).toHaveCount(1);
    await expect(page.locator(`#estimate-options option[value="${custom}"]`)).toHaveCount(1);
    await estimate.fill('   ');
    await expect(save).toBeDisabled();
    await estimate.fill('  13,5 jours  ');
    await save.click();
    await expect(guest.getByText('Estimation enregistrée')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('region', { name: 'Historique' })).toContainText('13,5 jours');
    await expect(page.getByRole('region', { name: 'File de tickets' })).toContainText('13,5 jours');
  } finally {
    await guest.close();
  }
});

test('une coupure ou une réponse tardive ne supprime pas la saisie libre', async ({ page }) => {
  const { apiUrl } = await createRoom(page, 'Sofia');
  await page.getByRole('button', { name: 'Libre', exact: true }).click();
  const field = page.getByRole('textbox', { name: 'Valeur libre' });
  const choice = page.getByRole('button', { name: /Retirer mon vote/ });
  await field.fill('XL');
  await page.route(`${apiUrl}/actions`, (route) => route.abort(), { times: 1 });
  await field.press('Enter');
  await expect(page.getByRole('alert')).toContainText('La connexion a été interrompue');
  await expect(field).toHaveValue('XL');
  await expect(choice).toHaveCount(0);

  await page.route(
    `${apiUrl}/actions`,
    async (route) => {
      await field.fill('XXL');
      await route.continue();
    },
    { times: 1 },
  );
  await field.press('Enter');
  await expect(choice).toHaveText('XL');
  await expect(choice).toBeEnabled();
  await expect(field).toHaveValue('XXL');
  await field.press('Enter');
  await expect(choice).toHaveText('XXL');
  await expect(field).toHaveValue('');
});

test('un flux bloqué pendant la bascule est remplacé sans perdre le vote', async ({ page }) => {
  const { apiUrl } = await createRoom(page, 'Mathilde');
  await page.getByRole('button', { name: 'Libre', exact: true }).click();
  const field = page.getByRole('textbox', { name: 'Valeur libre' });
  await field.fill('XS');
  await field.press('Enter');
  const choice = page.getByRole('button', { name: 'Retirer mon vote (XS)' });
  await expect(choice).toBeVisible();

  await page.route(
    `${apiUrl}/events`,
    (route) =>
      route.fulfill({ contentType: 'text/event-stream', body: 'event: handoff\ndata: {}\n\n' }),
    { times: 1 },
  );
  const stalled = page.waitForRequest(`${apiUrl}/events?resume=1`);
  const restored = page.waitForResponse(`${apiUrl}/events?resume=2`);
  await page.route(`${apiUrl}/events?resume=1`, () => {}, { times: 1 });
  await page.reload();
  await stalled;
  await field.fill('M');
  expect((await restored).status()).toBe(200);
  await expect(page.getByText('En direct', { exact: true })).toBeVisible();
  await expect(choice).toBeVisible();
  await expect(field).toHaveValue('M');
  await field.press('Enter');
  await expect(page.getByRole('button', { name: 'Retirer mon vote (M)' })).toBeVisible();
});

test('la salle est accessible sur mobile et le build sert les en-têtes attendus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { roomUrl } = await createRoom(page, 'Sasha');
  const response = await page.goto(roomUrl);
  expect(response?.status()).toBe(200);
  expect(response?.headers()['content-security-policy']).toContain("script-src 'self'");
  const add = page.getByRole('button', { name: 'Ajouter un ticket', exact: true });
  await expect(add).toBeVisible();
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Titre du ticket' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await page.getByRole('button', { name: 'Libre', exact: true }).click();
  const vote = page.getByRole('button', { name: 'Voter 3', exact: true });
  await expect(vote).toBeEnabled();
  await vote.focus();
  await page.keyboard.press('Space');
  await expect(vote).toHaveAttribute('aria-pressed', 'true');
  await expect(vote).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('les cartes personnalisées persistent après rechargement', async ({ page }) => {
  const { apiUrl } = await createRoom(page, 'Célia');
  await page.getByRole('button', { name: 'Libre', exact: true }).click();
  await page.getByRole('button', { name: 'Voter 3', exact: true }).click();
  await revealAndSave(page, '3');
  await page.getByRole('button', { name: 'Réglages de la salle', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Réglages de la salle' });
  await settings.getByRole('textbox', { name: 'Nom du jeu' }).fill('Taille des tâches');
  await settings.getByRole('textbox', { name: 'Valeur de la carte 1', exact: true }).fill('Mini');
  await settings.getByLabel('Couleur de la carte 1', { exact: true }).fill('#f4ae22');
  await settings.getByRole('button', { name: 'Enregistrer le jeu' }).click();
  await expect(settings).toBeHidden();

  const state = await (await page.request.get(apiUrl)).json();
  expect(state.deck.name).toBe('Fibonacci');
  expect(state.configuredDeck.name).toBe('Taille des tâches');
  expect(state.configuredDeck.cards[0]).toMatchObject({ label: 'Mini', color: '#f4ae22' });
  await page.reload();
  await page.getByRole('button', { name: 'Réglages de la salle', exact: true }).click();
  await expect(settings.getByRole('textbox', { name: 'Nom du jeu' })).toHaveValue(
    'Taille des tâches',
  );
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await page.getByRole('button', { name: 'Manche suivante' }).click();
  await expect(page.getByRole('button', { name: 'Voter Mini', exact: true })).toBeEnabled();
});
