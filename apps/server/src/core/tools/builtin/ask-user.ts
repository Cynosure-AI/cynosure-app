import { randomUUID } from 'node:crypto'
import type { UserQuestion } from '@shared/types'
import type { ApprovalResult } from '../../agent/hitl-gate.js'
import { whileWaitingForUser } from '../../agent/work-timeout.js'
import type { ToolDefinition } from '../../gateway/providers/base.provider.js'
import { getEventBus } from '../../telemetry/event-bus.js'
import { ASK_USER_TOOL_NAME } from './ask-user-name.js'

const MAX_QUESTIONS = 4
const MAX_OPTIONS = 4

const SKIPPED = 'The user skipped the questions. Continue with your best judgement, say which assumptions you made, and do not ask the same again.'
const REPLIED = 'The user replied with a message instead of answering here. Their message follows; treat it as the answer.'

/** Questions waiting for an answer, by conversation. */
const openQuestions = new Map<string, Set<() => void>>()

/** A message the user sends while a question is open answers it: close the question so the run can read the message. */
export function answerQuestionsByMessage(conversationId: string): void {
  for (const close of [...openQuestions.get(conversationId) ?? []]) close()
}

function cancelled(): Error {
  return new DOMException('Cancelled by user', 'AbortError')
}

/** Show the questions as a card in the conversation and wait. Resolves with null when the user sent a message instead. */
function askUser(conversationId: string, questions: UserQuestion[], signal?: AbortSignal): Promise<ApprovalResult | null> {
  const taskId = randomUUID()
  const eventBus = getEventBus()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelled())
      return
    }
    const finish = () => {
      signal?.removeEventListener('abort', onAbort)
      const open = openQuestions.get(conversationId)
      open?.delete(onMessage)
      if (!open?.size) openQuestions.delete(conversationId)
    }
    const withdraw = () => {
      finish()
      eventBus.emit('hitl:cancel-request', { taskId, conversationId })
    }
    const onAbort = () => {
      withdraw()
      reject(cancelled())
    }
    const onMessage = () => {
      withdraw()
      resolve(null)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    openQuestions.set(conversationId, (openQuestions.get(conversationId) ?? new Set()).add(onMessage))
    eventBus.emit('hitl:request', {
      taskId,
      conversationId,
      toolCalls: [{
        id: taskId,
        type: 'function',
        function: { name: ASK_USER_TOOL_NAME, arguments: JSON.stringify({ questions }) },
        questions,
      }],
      resolve: (answer: ApprovalResult) => {
        finish()
        resolve(answer)
      },
    })
  })
}

/** The answers per question, from the card (`answers`) or a channel's option button (`option`, for a single question). */
function readAnswers(questions: UserQuestion[], content: Record<string, unknown> | undefined): string[][] {
  if (typeof content?.option === 'number') {
    const option = questions[0].options?.[content.option]
    return [option ? [option.label] : []]
  }
  const answers = Array.isArray(content?.answers) ? content.answers as unknown[] : []
  return questions.map((_, index) => {
    const answer = answers[index]
    return Array.isArray(answer) ? answer.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []
  })
}

/** Lets the assistant ask the user before or during its work. Only for runs somebody is there to answer. */
export function makeAskUserTool(conversationId: string): ToolDefinition {
  return {
    name: ASK_USER_TOOL_NAME,
    execution: { readOnly: true },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: [
      'Ask the user questions and wait for the answers. They are shown as a card with your options; the user can always type an answer of their own or skip.',
      'Use it before you start when the request leaves something open that only the user can decide and that changes the result, such as scope, audience, style or a choice between approaches. Use it later when such a decision comes up.',
      'Do not use it for what you can find out yourself or what has an obvious default, nor for permission to run a tool, which is asked for separately.',
      'Ask everything you need in one call, and call no other tool in the same response, since the answers may change what you do next.',
    ].join(' '),
    // Waiting for the user does not count against this.
    timeout: 10_000,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_QUESTIONS,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              question: { type: 'string', minLength: 1, description: 'One specific question that can be understood on its own.' },
              header: { type: 'string', description: 'The topic in one or two words, such as "Style". Names the question\'s tab when you ask several.' },
              options: {
                type: 'array',
                minItems: 2,
                maxItems: MAX_OPTIONS,
                description: 'Suggested answers. Put a recommended one first and end its label with "(recommended)". Do not add "Other". Leave options out for an open question.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    label: { type: 'string', minLength: 1, description: 'The answer in a few words.' },
                    description: { type: 'string', description: 'What choosing it means, in one short sentence.' },
                  },
                  required: ['label'],
                },
              },
              multiSelect: { type: 'boolean', description: 'Whether several options can be chosen. Default: false.' },
            },
            required: ['question'],
          },
        },
      },
      required: ['questions'],
    },
    execute: async (params, signal) => {
      const { questions } = params as unknown as { questions: UserQuestion[] }
      const answer = await whileWaitingForUser(askUser(conversationId, questions, signal))
      if (!answer) return { success: true, output: REPLIED }
      const answers = answer.approved ? readAnswers(questions, answer.content) : []
      if (!answers.some((items) => items.length)) return { success: true, output: SKIPPED }
      return {
        success: true,
        output: questions.map(({ question }, index) =>
          `Question: ${question}\nAnswer: ${answers[index].join('; ') || '(no answer; use your best judgement)'}`).join('\n\n'),
      }
    },
  }
}
