/** Stands in for the reply of a run whose last round had no text. */
export const EMPTY_REPLY = '(completed)'

/** Everything a run told the user as its reply, including what it said before open tasks continued it. */
export function completeReply({ content, earlierReplies = [] }: { content: string; earlierReplies?: string[] }): string {
    const closing = earlierReplies.length && content === EMPTY_REPLY ? '' : content
    return [...earlierReplies, closing].filter((text) => text.trim()).join('\n\n')
}
