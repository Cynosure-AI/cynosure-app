const WAIT_MESSAGE_START = 'Scheduled wait ended (requested '

/** The message that resumes a chat after `schedule_wait`. It is saved as a user message, but the assistant wrote its note. */
export function waitMessageHeading(times: { createdAt: number; scheduledAt: number; resumedAt: number }): string {
    const iso = (time: number) => new Date(time).toISOString()
    return `${WAIT_MESSAGE_START}${iso(times.createdAt)}, due ${iso(times.scheduledAt)}, resumed ${iso(times.resumedAt)}).`
}

export function isWaitMessage(content: string): boolean {
    return content.startsWith(WAIT_MESSAGE_START)
}
