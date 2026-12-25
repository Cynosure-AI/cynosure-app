/**
 * Matches a model's regular expression against lines in a worker thread.
 * Some patterns, such as `(a+)+$`, take exponential time on a short line, and
 * nothing can interrupt a match on the thread it runs on. There it would stop
 * the whole server; a worker can be ended.
 */
import { Worker } from 'node:worker_threads'

/** Matching time one search may use, over all its files. */
const SEARCH_TIME_LIMIT_MS = 10_000

export interface LineMatch {
    /** 0-based index of the line. */
    line: number
    /** Where the first match on the line starts, and its length. */
    column: number
    length: number
}

export class PatternTooSlowError extends Error {
    constructor(pattern: string, limitMs: number) {
        super(`Matching the pattern "${pattern}" took longer than ${limitMs / 1000} seconds, so the search was stopped. Use a simpler pattern: avoid repeating a group that already repeats, such as (a+)+ or (.*)*, or search for plain text.`)
        this.name = 'PatternTooSlowError'
    }
}

// Passed as source, so it needs no file of its own in the build or the desktop package.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const regex = new RegExp(workerData.source, workerData.flags)
parentPort.on('message', ({ lines, max }) => {
    const matches = []
    for (let line = 0; line < lines.length && matches.length < max; line++) {
        const match = regex.exec(lines[line])
        if (match) matches.push({ line, column: match.index, length: match[0].length })
    }
    parentPort.postMessage(matches)
})
`

/** One search with one pattern. Call `find` for each text in turn, then `close`. */
export class LineSearch {
    private worker: Worker | undefined
    private remainingMs: number

    constructor(private readonly regex: RegExp, private readonly limitMs = SEARCH_TIME_LIMIT_MS) {
        this.remainingMs = limitMs
    }

    /** The first `max` lines that match. Throws PatternTooSlowError once the search has used up its time. */
    async find(lines: string[], max: number): Promise<LineMatch[]> {
        if (!lines.length || max <= 0) return []
        const worker = this.worker ??= new Worker(WORKER_SOURCE, {
            eval: true,
            execArgv: [],
            workerData: { source: this.regex.source, flags: this.regex.flags },
        })
        const started = performance.now()
        let timer: NodeJS.Timeout | undefined
        let onMessage!: (matches: LineMatch[]) => void
        let onError!: (error: Error) => void
        try {
            return await new Promise<LineMatch[]>((resolve, reject) => {
                onMessage = resolve
                onError = reject
                worker.once('message', onMessage)
                worker.once('error', onError)
                timer = setTimeout(() => reject(new PatternTooSlowError(this.regex.source, this.limitMs)), Math.max(0, this.remainingMs))
                worker.postMessage({ lines, max })
            })
        } catch (error) {
            await this.close()
            throw error
        } finally {
            clearTimeout(timer)
            worker.off('message', onMessage)
            worker.off('error', onError)
            this.remainingMs -= performance.now() - started
        }
    }

    async close(): Promise<void> {
        const worker = this.worker
        this.worker = undefined
        await worker?.terminate()
    }
}
