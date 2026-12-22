import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { whileWaitingForUser, WorkTimeout } from './work-timeout.js'

describe('WorkTimeout', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    test('aborts after its limit, and not once cleared', async () => {
        const expired = new WorkTimeout(1_000)
        const cleared = new WorkTimeout(1_000)
        cleared.clear()
        await vi.advanceTimersByTimeAsync(1_001)
        expect(expired.signal.reason).toMatchObject({ name: 'TimeoutError' })
        expect(cleared.signal.aborted).toBe(false)
    })

    test('stands still while the user is asked, also for the limits around it', async () => {
        const outer = new WorkTimeout(2_000)
        let answer!: () => void
        const { inner, wait } = outer.run(() => {
            const inner = new WorkTimeout(1_000)
            return { inner, wait: inner.run(() => whileWaitingForUser(new Promise<void>((resolve) => { answer = resolve }))) }
        })
        await vi.advanceTimersByTimeAsync(60_000)
        expect([inner.signal.aborted, outer.signal.aborted]).toEqual([false, false])
        expect(inner.elapsedMs()).toBeLessThan(5)

        answer()
        await wait
        await vi.advanceTimersByTimeAsync(1_001)
        expect([inner.signal.aborted, outer.signal.aborted]).toEqual([true, false])
        await vi.advanceTimersByTimeAsync(1_000)
        expect(outer.signal.aborted).toBe(true)
    })

    test('resumes only when the last of several questions is answered', async () => {
        const limit = new WorkTimeout(1_000)
        const answers: Array<() => void> = []
        const ask = () => limit.run(() => whileWaitingForUser(new Promise<void>((resolve) => answers.push(resolve))))
        const waits = [ask(), ask()]
        answers[0]()
        await waits[0]
        await vi.advanceTimersByTimeAsync(5_000)
        expect(limit.signal.aborted).toBe(false)
        answers[1]()
        await waits[1]
        await vi.advanceTimersByTimeAsync(1_001)
        expect(limit.signal.aborted).toBe(true)
    })
})
