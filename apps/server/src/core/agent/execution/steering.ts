import type { ChatMessage } from '../../gateway/providers/base.provider.js'
import type { RunEvents } from './run-events.js'
import type { ResolvedExecutorConfig } from './types.js'

/** Lets the user redirect a run: interrupts the model request and adds their message at the next boundary. */
export class Steering {
    requested = false
    private abortController: AbortController | null = null

    constructor(
        private readonly config: ResolvedExecutorConfig,
        private readonly events: RunEvents,
    ) {}

    /** Interrupt only the current model request. In-flight tools keep the global signal. */
    request(): void {
        this.requested = true
        this.abortController?.abort(new DOMException('Steering requested', 'AbortError'))
    }

    /** The signal of the next model request: a Stop or a new steering message aborts it. */
    modelSignal(): AbortSignal {
        this.abortController = new AbortController()
        if (this.requested) {
            this.abortController.abort(new DOMException('Steering requested', 'AbortError'))
        }
        return this.config.signal
            ? AbortSignal.any([this.config.signal, this.abortController.signal])
            : this.abortController.signal
    }

    /** Add waiting steering messages to the context. Returns whether there were any. */
    async apply(messages: ChatMessage[], streamId: string): Promise<boolean> {
        if (!this.requested || !this.config.takeSteeringMessages) return false
        this.requested = false
        const steering = await this.config.takeSteeringMessages()
        if (!steering.length) return false
        messages.push(...steering.map((message) => ({ ...message, metadata: { ...message.metadata, followUp: 'steering' } })))
        this.events.chat({ type: 'stream-discard', streamId, scope: this.events.scope })
        this.events.chat({ type: 'stream-reset', streamId, scope: this.events.scope })
        return true
    }

    modelRequestEnded(): void {
        this.abortController = null
    }
}
