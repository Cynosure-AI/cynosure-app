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
