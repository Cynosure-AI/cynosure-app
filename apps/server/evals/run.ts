/**
 * Runs the eval tasks against a real model. This sends requests to the
 * provider, which costs money for paid models:
 *
 *   CYNOSURE_EVAL_API_KEY=… pnpm --filter cynosure-server eval --provider anthropic --model <id>
 *
 * --tasks a,b    only these tasks          --repeat n    run each task n times
 * --base-url u   another API address       --out file    save all results as JSON
 * --list         show the tasks and exit
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { parseArgs } from 'node:util'
import type { LLMProviderConfig } from '../src/core/gateway/providers/base.provider.js'
import type { EvalResult } from './harness.js'
import { EVAL_TASKS } from './tasks.js'

const PROVIDER_ID = 'eval'

async function main(): Promise<number> {
    const { values } = parseArgs({
        options: {
            provider: { type: 'string' }, model: { type: 'string' }, 'base-url': { type: 'string' },
            tasks: { type: 'string' }, repeat: { type: 'string', default: '1' }, out: { type: 'string' },
            list: { type: 'boolean', default: false },
        },
    })
    if (values.list) {
        for (const task of EVAL_TASKS) console.log(`${task.id.padEnd(24)}${task.measures}`)
        return 0
    }
    if (!values.provider || !values.model) throw new Error('Name the model to test: --provider <type> --model <id>. Use --list to see the tasks.')
    const repeat = Number(values.repeat)
    if (!Number.isInteger(repeat) || repeat < 1) throw new Error('--repeat has to be a whole number of at least 1.')
    const names = values.tasks?.split(',').map((name) => name.trim())
    const unknown = names?.filter((name) => !EVAL_TASKS.some((task) => task.id === name))
    if (unknown?.length) throw new Error(`Unknown tasks: ${unknown.join(', ')}. Use --list to see the tasks.`)
    const tasks = names ? EVAL_TASKS.filter((task) => names.includes(task.id)) : EVAL_TASKS

    // The database, session content, and workspaces of the runs go here, never to the user's data.
    const root = mkdtempSync(path.join(tmpdir(), 'cynosure-eval-'))
    process.env.CYNOSURE_DATA_DIR = path.join(root, 'data')
    const { closeDb } = await import('../src/db/database.js')
    const { LLMGateway } = await import('../src/core/gateway/gateway.js')
    const { runEvalTask } = await import('./harness.js')
    try {
        const gateway = new LLMGateway()
        gateway.registerProvider({
            id: PROVIDER_ID, name: values.provider, type: values.provider as LLMProviderConfig['type'],
            baseUrl: values['base-url'] ?? '', apiKey: process.env.CYNOSURE_EVAL_API_KEY,
            defaultModel: values.model, availableModels: [values.model],
            supportsStreaming: true, supportsToolCalls: true, supportsVision: false,
        })
        // Most hosted providers have a fixed address; the key must not go there by surprise.
        const address = gateway.getProvider(PROVIDER_ID)?.config.baseUrl
        if (values['base-url'] && address !== values['base-url']) {
            throw new Error(`--base-url does not apply to ${values.provider}${address ? `, which uses ${address}` : ''}.`)
        }
        console.log(`${tasks.length} tasks × ${repeat} with ${values.model}\n`)
        console.log(row(['task', 'result', 'time', 'first', 'rounds', 'parallel', 'input', 'cached', 'output', 'peak', 'summaries']))
        const results: EvalResult[] = []
        for (const task of tasks) {
            for (let run = 0; run < repeat; run++) {
                const result = await runEvalTask(task, { gateway, providerId: PROVIDER_ID, model: values.model }, root)
                results.push(result)
                console.log(describe(result))
            }
        }
        const sum = (pick: (metrics: EvalResult['metrics']) => number) => results.reduce((total, { metrics }) => total + pick(metrics), 0)
        const input = sum((metrics) => metrics.inputTokens)
        const cached = sum((metrics) => metrics.cachedTokens)
        const passed = results.filter((result) => result.passed).length
        console.log(`\n${passed} of ${results.length} passed; ${input} input tokens (${input ? Math.round(cached / input * 100) : 0}% cached), ${sum((metrics) => metrics.outputTokens)} output tokens`)
        if (values.out) {
            writeFileSync(values.out, JSON.stringify({ provider: values.provider, model: values.model, date: new Date().toISOString(), results }, null, 2))
        }
        return passed === results.length ? 0 : 1
    } finally {
        closeDb()
        rmSync(root, { recursive: true, force: true })
    }
}

const row = (cells: Array<string | number>) => cells.map((cell, index) => String(cell).padEnd(index === 0 ? 24 : 10)).join('')

function describe({ task, passed, problems, metrics }: EvalResult): string {
    const seconds = (ms: number | undefined) => ms === undefined ? '–' : `${(ms / 1000).toFixed(1)}s`
    return [
        row([task, passed ? 'pass' : 'FAIL', seconds(metrics.durationMs), seconds(metrics.firstOutputMs), metrics.toolRounds, metrics.parallelTools,
            metrics.inputTokens, metrics.cachedTokens, metrics.outputTokens, metrics.peakInputTokens, metrics.summaries]),
        ...problems.map((problem) => `    ${problem}`),
    ].join('\n')
}

main().then((code) => { process.exitCode = code }, (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
})
