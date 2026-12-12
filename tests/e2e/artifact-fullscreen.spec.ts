import { expect, test } from '@playwright/test'

test('a full-screen artifact follows the workspace when the sidebar collapses', async ({ page }) => {
  const title = 'Recipe collection'
  await page.addInitScript(() => {
    localStorage.setItem('cy-onboarding-complete', 'true')
    localStorage.setItem('cy-theme', 'blackwall')
  })
  await page.route('**/api/artifacts/recipes', (route) => route.fulfill({
    json: {
      id: 'recipes', title, type: 'markdown', currentVersion: 1,
      versions: [{ version: 1, title }],
    },
  }))
  await page.route('**/api/artifacts/recipes/versions/1', (route) => route.fulfill({
    json: { artifactId: 'recipes', title, type: 'markdown', version: 1, content: '# Recipes' },
  }))
  await page.goto('/artifacts/recipes')

  const workspace = page.getByRole('main')
  const artifact = page.getByRole('region', { name: `Artifact: ${title}` })
  const titleButton = artifact.getByRole('button', { name: title, exact: true })
  await expect(titleButton).toBeVisible()
  await artifact.getByRole('button', { name: 'Full screen', exact: true }).click()
  const expandedBounds = (await workspace.boundingBox())!
  expect(await artifact.boundingBox()).toEqual(expandedBounds)
  await titleButton.click()
  await expect(artifact.getByRole('textbox', { name: 'Artifact title' })).toBeFocused()

  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect.poll(async () => (await workspace.boundingBox())!.width).toBeGreaterThan(expandedBounds.width)
  await expect.poll(async () => artifact.evaluate((element) => {
    const workspaceBounds = element.closest('main')!.getBoundingClientRect()
    const artifactBounds = element.getBoundingClientRect()
    return artifactBounds.x === workspaceBounds.x && artifactBounds.width === workspaceBounds.width
  })).toBe(true)
  await titleButton.click()
  await expect(artifact.getByRole('textbox', { name: 'Artifact title' })).toBeFocused()
  await artifact.getByRole('tab', { name: 'Code' }).click()
  await expect(artifact.getByRole('tab', { name: 'Code' })).toHaveAttribute('aria-selected', 'true')
})

test('the version menu stays inside the page, also in full screen', async ({ page }) => {
  const title = 'Recipe collection'
  await page.addInitScript(() => localStorage.setItem('cy-onboarding-complete', 'true'))
  await page.route('**/api/artifacts/recipes', (route) => route.fulfill({
    json: {
      id: 'recipes', title, type: 'markdown', currentVersion: 2,
      versions: [{ version: 1, title, createdAt: 1 }, { version: 2, title, createdAt: 2 }],
    },
  }))
  await page.route('**/api/artifacts/recipes/versions/*', (route) => route.fulfill({
    json: { artifactId: 'recipes', title, type: 'markdown', version: 2, content: '# Recipes' },
  }))
  await page.goto('/artifacts/recipes')

  const workspace = page.getByRole('main')
  const artifact = page.getByRole('region', { name: `Artifact: ${title}` })
  const versionButton = artifact.getByRole('combobox')
  const menu = artifact.getByRole('listbox')

  async function expectMenuInside(): Promise<void> {
    await versionButton.click()
    await expect(menu).toBeVisible()
    // Selecting the current option scrolls it into view, which must not shift the page.
    expect(await workspace.evaluate((element) => [element.scrollLeft, element.scrollWidth - element.clientWidth])).toEqual([0, 0])
    const bounds = (await workspace.boundingBox())!
    for (const box of [(await versionButton.boundingBox())!, (await menu.boundingBox())!]) {
      expect(box.x).toBeGreaterThanOrEqual(bounds.x)
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width)
    }
    await versionButton.click()
    await expect(menu).toBeHidden()
  }

  await expectMenuInside()
  await artifact.getByRole('button', { name: 'Full screen', exact: true }).click()
  await expectMenuInside()
})
