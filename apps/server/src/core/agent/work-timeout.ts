import { AsyncLocalStorage } from 'node:async_hooks'

const activeTimeout = new AsyncLocalStorage<WorkTimeout>()

/**
 * A time limit for work that may have to wait for the user. The clock stands
 * still while an approval or a question is open, also for the limits around it:
 * a sub-agent's wait counts neither against the sub-agent nor its caller's tool call.
 */
export class WorkTimeout {
    private readonly controller = new AbortController()
    private readonly parent = activeTimeout.getStore()
    private timer: NodeJS.Timeout | undefined
    private worked = 0
    private resumedAt = 0
    private waits = 0

    constructor(private readonly limitMs: number) {
        this.start()
    }

    get signal(): AbortSignal {
        return this.controller.signal
    }

    /** The limit whose work is running now, if any. */
    static current(): WorkTimeout | undefined {
        return activeTimeout.getStore()
    }

    /** Time spent so far, without waits for the user. */
    elapsedMs(): number {
        return this.worked + (this.waits ? 0 : performance.now() - this.resumedAt)
    }

    /** Run work under this limit. */
    run<T>(work: () => T): T {
        return activeTimeout.run(this, work)
    }

    async pauseDuring<T>(wait: Promise<T>): Promise<T> {
        this.pause()
        try {
            return await wait
        } finally {
            this.resume()
        }
    }

    clear(): void {
        clearTimeout(this.timer)
    }

    private start(): void {
        this.resumedAt = performance.now()
        this.timer = setTimeout(() => {
            this.controller.abort(new DOMException(`Timed out after ${Math.round(this.limitMs / 1000)}s`, 'TimeoutError'))
        }, Math.max(0, this.limitMs - this.worked))
        this.timer.unref?.()
    }

    private pause(): void {
        this.parent?.pause()
        if (this.waits++ > 0) return
        clearTimeout(this.timer)
        this.worked += performance.now() - this.resumedAt
    }

    private resume(): void {
        this.parent?.resume()
        if (--this.waits > 0 || this.signal.aborted) return
        this.start()
    }
}

/** Wait for the user without using up the time limit of the work that asked. */
export function whileWaitingForUser<T>(wait: Promise<T>): Promise<T> {
    return WorkTimeout.current()?.pauseDuring(wait) ?? wait
}
