import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const Database = createRequire(resolve('apps/server/package.json'))('better-sqlite3')

function addArtifact(id: string, type: string, content: string): void {
  const db = new Database(resolve('.tmp/e2e-data/data/sqlite/cynosure.db'))
  db.pragma('foreign_keys = ON')
  db.prepare('DELETE FROM artifacts WHERE id = ?').run(id)
  db.prepare('INSERT INTO artifacts (id, title, type, current_version, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)').run(id, id, type)
  db.prepare('INSERT INTO artifact_versions (artifact_id, version, title, content, created_at) VALUES (?, 1, ?, ?, 1)').run(id, id, content)
  db.close()
}

/** Only this computer is reachable, as without an internet connection. */
async function openOffline(page: Page, path: string): Promise<void> {
  await page.addInitScript(() => {
    // Sandboxed artifact frames have no storage of their own.
    if (window.origin === 'null') return
    localStorage.setItem('cy-onboarding-complete', 'true')
    localStorage.setItem('cy-theme', 'blackwall')
  })
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort())
  await page.goto(path)
}

const COUNTER = `import { useState } from 'react'
import { Bar, BarChart } from 'recharts'
import { Plus } from 'lucide-react'
import debounce from 'lodash/debounce'
export default function Counter() {
  const [count, setCount] = useState(Number(localStorage.getItem('count') ?? 0))
  const add = () => { localStorage.setItem('count', String(count + 1)); setCount(count + 1) }
  return <main id="box" className="bg-white p-4 dark:bg-black">
    <button onClick={add}><Plus />Count {count} {typeof debounce}</button>
    <BarChart width={200} height={100} data={[{ v: 1 }]}><Bar dataKey="v" isAnimationActive={false} /></BarChart>
  </main>
}`

test('a React artifact works offline, follows the theme and keeps its data', async ({ page }) => {
  addArtifact('counter', 'react', COUNTER)
  await page.emulateMedia({ colorScheme: 'light' })
  await openOffline(page, '/artifacts/counter')
  const frame = page.frameLocator('iframe[title="Artifact preview"]')
  await expect(frame.getByRole('button')).toHaveText('Count 0 function')
  await expect(frame.locator('.recharts-bar-rectangle')).toHaveCount(1)
  // The theme is dark, the operating system light.
  await expect(frame.locator('#box')).toHaveCSS('background-color', 'rgb(0, 0, 0)')

  await frame.getByRole('button').click()
  await frame.getByRole('button').click()
  // Reloads at once, while the last change may still be on its way.
  await page.getByRole('button', { name: 'Reload preview' }).click()
  await expect(frame.getByRole('button')).toHaveText('Count 2 function')
  await page.reload()
  await expect(frame.getByRole('button')).toHaveText('Count 2 function')

  await page.getByRole('button', { name: 'Clear saved data' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Clear data' }).click()
  await expect(frame.getByRole('button')).toHaveText('Count 0 function')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a library that cannot be loaded is reported instead of a blank page', async ({ page }) => {
  addArtifact('unbundled', 'react', "import { add } from 'lodash/fp'\nexport default () => <p>{add(1, 2)}</p>")
  await openOffline(page, '/artifacts/unbundled')
  await expect(page.getByRole('alert')).toContainText('could not be loaded')
})

test('an open window runs a new version out of sight and reports its errors', async ({ page }) => {
  addArtifact('broken', 'react', 'export default function Broken() { return <p>{missing.name}</p> }')
  addArtifact('flow', 'mermaid', 'graph TD\n A[unclosed --> B')
  await page.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer()
    server.onMessage((message) => socket.send(message))
    let asked = false
    socket.onMessage((message) => {
      server.send(message)
      if (asked) return
      asked = true
      for (const [artifactId, type] of [['broken', 'react'], ['flow', 'mermaid']]) {
        socket.send(JSON.stringify({ event: 'artifact:check', data: { checkId: artifactId, conversationId: 'c', artifactId, version: 1, type } }))
      }
    })
  })
  const report = (id: string) => page.waitForRequest((request) => request.url().endsWith(`/api/artifacts/checks/${id}`))
  const reports = Promise.all([report('broken'), report('flow')])
  await openOffline(page, '/')
  const [broken, flow] = (await reports).map((request) => (request.postDataJSON() as { errors: { message: string }[] }).errors)
  expect(broken[0].message).toContain('missing is not defined')
  expect(flow[0].message).toContain('Parse error')
  await expect(page.locator('.artifact-checker')).toHaveCount(0)
})

test('source edited in the Code tab becomes a new version', async ({ page }) => {
  const lines = Array.from({ length: 80 }, (_, index) => `<p>Line ${index}${index === 40 ? ' long'.repeat(80) : ''}</p>`)
  addArtifact('by-hand', 'html', lines.join('\n'))
  await openOffline(page, '/artifacts/by-hand')
  await page.getByRole('tab', { name: 'Code' }).click()
  const source = page.getByRole('textbox', { name: 'Artifact source' })

  // The typed text lies exactly over the highlighted text, and only their container scrolls.
  const layers = await source.evaluate((area: HTMLTextAreaElement) => {
    const text = area.previousElementSibling as HTMLElement
    const [a, b] = [area, text].map((element) => element.getBoundingClientRect())
    const [c, d] = [area, text].map((element) => getComputedStyle(element))
    return {
      sameBox: a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height,
      sameText: c.font === d.font && c.lineHeight === d.lineHeight && c.padding === d.padding,
      overflow: [area.scrollWidth - area.clientWidth, area.scrollHeight - area.clientHeight],
    }
  })
  expect(layers).toEqual({ sameBox: true, sameText: true, overflow: [0, 0] })

  await source.focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n<h1>By hand</h1>')
  // The caret stays in view.
  expect(await source.evaluate((area) => {
    const view = area.closest('.code-editor')!
    return view.scrollHeight - view.clientHeight - view.scrollTop
  })).toBeLessThan(30)
  await page.keyboard.press('Tab')
  await expect(source).toHaveValue(/<\/h1> {2}$/)
  await page.keyboard.press('Control+z')
  await expect(source).not.toHaveValue(/ {2}$/)

  await page.keyboard.press('Control+s')
  await expect(page.getByRole('combobox', { name: 'Version' })).toHaveText(/v2/)
  await page.getByRole('tab', { name: 'Preview' }).click()
  await expect(page.frameLocator('iframe[title="Artifact preview"]').getByRole('heading', { name: 'By hand' })).toBeVisible()
})
