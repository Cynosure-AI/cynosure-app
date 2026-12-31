import type { ToolBehaviorAnnotations, ToolCall, ToolDefinition } from '../gateway/providers/base.provider.js'
import { getEventBus } from '../telemetry/event-bus.js'
import { getDb } from '../../db/database.js'
import { isAnnotationAutoApprovedTool, isAutoModeTool, isReadOnlyModeTool, isSystemAutoApprovedTool, needsUserApproval } from '../tools/tool-policy.js'
import { fileToolNeedsFolderApproval, getShellPathScope, isScratchpadOnlyCall, runInFileAccessScope } from '../tools/builtin/file-access-policy.js'
import { getPermissionMode } from '../chat/permission-mode.js'
import { reviewShellCommand, type ShellCommandReview } from '../tools/builtin/shell-classifier.js'
import type { ReviewCall, ReviewVerdict } from './approval-review.js'
import { whileWaitingForUser } from './work-timeout.js'

type NamespacedTool = ToolDefinition & { namespaceId?: string; originalName?: string }

export interface ShellApprovalDetails extends ShellCommandReview {
  command: string
  explanation?: string
  cwd?: string
}

/** Reviews shell_execute calls from their command text; other calls return undefined. */
function reviewShellCall(toolCall: ToolCall, tool: NamespacedTool | undefined, conversationId: string | undefined): ShellApprovalDetails | undefined {
  if (tool?.namespaceId !== 'builtin:shell') return undefined
  let args: Record<string, unknown>
  try { args = JSON.parse(toolCall.function.arguments) as Record<string, unknown> } catch { return undefined }
  if (typeof args.command !== 'string') return undefined
  const { command } = args as { command: string }
  const cwd = typeof args.cwd === 'string' ? args.cwd : undefined
  return {
    command,
    explanation: typeof args.explanation === 'string' ? args.explanation : undefined,
    cwd,
    ...runInFileAccessScope(conversationId, () => reviewShellCommand(command, process.platform, getShellPathScope(cwd))),
  }
}

/** One call that may not run, and who decided that. The other calls of the round are not affected. */
export interface ToolCallRefusal {
  callId: string
  by: 'user' | 'permission-mode'
}

export interface ApprovalResult {
  approved: boolean
  /** Which calls may not run, when not all are approved. */
  refusals?: ToolCallRefusal[]
  denied?: boolean
  reason?: string
  /** What the user answered when an MCP server or the assistant asked a question. */
  content?: Record<string, unknown>
}

export interface ApprovalOptions {
  /** The agent approves all its tools itself. Read Only still applies. */
  autoApprove?: boolean
  /** Decides in Auto mode which calls run without the user. Without it, the user is asked. */
  review?: (calls: ReviewCall[]) => Promise<Map<string, ReviewVerdict>>
}

export class HITLGate {
  private eventBus = getEventBus()
  private pendingByConversation = new Map<string, string>() // taskId → conversationId
  private sessionApprovals = new Map<string, Set<string>>() // conversationId → Set<toolName>

  /** Returns the set of conversationIds that currently have a pending HITL request. */
  getPendingConversationIds(): Set<string> {
    return new Set(this.pendingByConversation.values())
  }

  /** Track a permission prompt that uses the HITL transport outside the normal tool approval gate. */
  trackExternalRequest(taskId: string, conversationId: string): void {
    this.pendingByConversation.set(taskId, conversationId)
  }

  clearExternalRequest(taskId: string): void {
    this.pendingByConversation.delete(taskId)
  }

  /** Clear pending HITL bookkeeping for a conversation and return affected task IDs. */
  clearPendingForConversation(conversationId: string): string[] {
    const taskIds: string[] = []
    for (const [taskId, pendingConversationId] of this.pendingByConversation.entries()) {
      if (pendingConversationId !== conversationId) continue
      taskIds.push(taskId)
      this.pendingByConversation.delete(taskId)
    }
    return taskIds
  }

  /** The user's saved Allow (true) or Ask (false) for this tool, if any. */
  getSavedChoice(toolName: string): boolean | undefined {
    const row = getDb().prepare('SELECT auto_approve FROM tool_approvals WHERE tool_name = ?').get(toolName) as { auto_approve: number } | undefined
    return row ? row.auto_approve === 1 : undefined
  }

  /** Returns the effective approval state: system, explicit user choice, then annotation default. */
  isAutoApproved(toolName: string, annotations?: ToolBehaviorAnnotations): boolean {
    if (isSystemAutoApprovedTool(toolName)) return true
    const db = getDb()
    const row = db.prepare('SELECT auto_approve FROM tool_approvals WHERE tool_name = ?').get(toolName) as { auto_approve: number } | undefined
    if (row) return row.auto_approve === 1
    return isAnnotationAutoApprovedTool(annotations)
  }

  /** Set auto-approve for a specific tool. */
  setAutoApprove(toolName: string, autoApprove: boolean): void {
    const db = getDb()
    db.prepare(
      'INSERT INTO tool_approvals (tool_name, auto_approve) VALUES (?, ?) ON CONFLICT(tool_name) DO UPDATE SET auto_approve = ?'
    ).run(toolName, autoApprove ? 1 : 0, autoApprove ? 1 : 0)
  }

  /** Get the full map of tool approval states. */
  getAllApprovals(): Record<string, boolean> {
    const db = getDb()
    const rows = db.prepare('SELECT tool_name, auto_approve FROM tool_approvals').all() as { tool_name: string; auto_approve: number }[]
    const result: Record<string, boolean> = {}
    for (const row of rows) {
      result[row.tool_name] = row.auto_approve === 1
    }
    return result
  }

  /** Bulk-set auto-approve for multiple tools at once. */
  setAutoApproveBulk(approvals: Record<string, boolean>): void {
    const db = getDb()
    const stmt = db.prepare(
      'INSERT INTO tool_approvals (tool_name, auto_approve) VALUES (?, ?) ON CONFLICT(tool_name) DO UPDATE SET auto_approve = ?'
    )
    const tx = db.transaction(() => {
      for (const [name, autoApprove] of Object.entries(approvals)) {
        stmt.run(name, autoApprove ? 1 : 0, autoApprove ? 1 : 0)
      }
    })
    tx()
  }

  /** Remove explicit choices so tools fall back to system and annotation policy. */
  resetAutoApproveBulk(toolNames: string[]): void {
    if (toolNames.length === 0) return

    const db = getDb()
    const stmt = db.prepare('DELETE FROM tool_approvals WHERE tool_name = ?')
    const tx = db.transaction(() => {
      for (const name of new Set(toolNames)) stmt.run(name)
    })
    tx()
  }

  async requestApproval(
    taskId: string,
    toolCalls: ToolCall[],
    signal?: AbortSignal,
    conversationId?: string,
    tools: ToolDefinition[] = [],
    options: ApprovalOptions = {},
  ): Promise<ApprovalResult> {
    const permissionMode = getPermissionMode(conversationId)
    if (permissionMode === 'full') return { approved: true }

    const toolsByName = new Map(tools.map((tool) => [tool.name, tool as NamespacedTool]))
    const annotationsByName = new Map(tools.map((tool) => [tool.name, tool.annotations]))
    const shellReviews = new Map<string, ShellApprovalDetails>()
    for (const tc of toolCalls) {
      const review = reviewShellCall(tc, toolsByName.get(tc.function.name), conversationId)
      if (review) shellReviews.set(tc.id, review)
    }
    // Enforce Read Only tools and its explicit exceptions, including for tools
    // offered before the chat switched to Read Only during a run.
    if (permissionMode === 'read-only') {
      const blocked = toolCalls.filter((tc) => !shellReviews.get(tc.id)?.readOnly
        && !isReadOnlyModeTool({ name: tc.function.name, annotations: annotationsByName.get(tc.function.name) }))
      if (blocked.length) {
        const allowed = toolCalls.filter((tc) => !blocked.includes(tc))
        // The rest still follows the normal approval policy below.
        const rest = allowed.length
          ? await this.requestApproval(taskId, allowed, signal, conversationId, tools, options)
          : undefined
        const refusals: ToolCallRefusal[] = blocked.map((tc) => ({ callId: tc.id, by: 'permission-mode' }))
        if (rest && !rest.approved) return { ...rest, refusals: [...refusals, ...(rest.refusals ?? [])] }
        return {
          approved: false,
          denied: true,
          refusals,
          reason: `This chat is in Read Only mode, so only read-only tools and project planning can run (blocked: ${[...new Set(blocked.map((tc) => {
            const reasons = shellReviews.get(tc.id)?.reasons
            return reasons?.length ? `${tc.function.name}, because ${reasons.join(' and ')}` : tc.function.name
          }))].join('; ')})`,
        }
      }
    }
    if (options.autoApprove) return { approved: true }

    // A folder card authorizes that file tool invocation, read-only shell
    // commands need no card, file tools are free in the conversation's own
    // scratchpad, and Auto runs local, non-destructive calls. All other calls
    // use the normal tool approval policy.
    const sessionSet = conversationId ? this.getSessionApprovals(conversationId) : undefined
    const specificallyApprovedCalls = new Set<string>()
    for (const tc of toolCalls) {
      // Read-only shell commands run while the shell tool follows default
      // approval; a saved Allow or Ask applies to every command.
      if (shellReviews.get(tc.id)?.readOnly && this.getSavedChoice(tc.function.name) === undefined) {
        specificallyApprovedCalls.add(tc.id)
        continue
      }
      const tool = toolsByName.get(tc.function.name)
      let args: Record<string, unknown>
      try { args = JSON.parse(tc.function.arguments) as Record<string, unknown> } catch { continue /* The executor reports invalid arguments. */ }
      // A tool the user set to Ask still asks in Auto.
      if (permissionMode === 'auto' && tool && isAutoModeTool(tool, args) && this.getSavedChoice(tc.function.name) !== false) {
        specificallyApprovedCalls.add(tc.id)
      }
      if (tool?.namespaceId !== 'builtin:files') continue
      const fileTool = tool.originalName || tool.name
      const approvedByFolder = await runInFileAccessScope(conversationId, async () =>
        await fileToolNeedsFolderApproval(fileTool, args)
        || (this.getSavedChoice(tc.function.name) !== false && await isScratchpadOnlyCall(fileTool, args)))
      if (approvedByFolder) specificallyApprovedCalls.add(tc.id)
    }
    const unapproved = toolCalls.filter(
      (tc) => !specificallyApprovedCalls.has(tc.id)
        && !isSystemAutoApprovedTool(tc.function.name)
        && !this.isAutoApproved(tc.function.name, annotationsByName.get(tc.function.name))
        && !sessionSet?.has(tc.function.name)
    )

    // In Auto, a model reviews what is left, except where only the user may decide.
    const reviewable = permissionMode === 'auto' && options.review
      ? unapproved.filter((tc) => !needsUserApproval(tc.function.name) && this.getSavedChoice(tc.function.name) !== false)
      : []
    const verdicts = reviewable.length
      ? await options.review!(reviewable.map((tc) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: tc.function.arguments,
        annotations: annotationsByName.get(tc.function.name),
        shellReasons: shellReviews.get(tc.id)?.reasons,
      })))
      : undefined
    const needsApproval = unapproved.filter((tc) => !verdicts?.get(tc.id)?.allow)

    // All calls either have an invocation-specific review or follow saved policy.
    if (needsApproval.length === 0) {
      return { approved: true }
    }

    if (conversationId) {
      this.pendingByConversation.set(taskId, conversationId)
    }

    // Emit to frontend, wait for user response (or abort)
    return whileWaitingForUser(new Promise<ApprovalResult>((resolve, reject) => {
      if (signal?.aborted) {
        this.pendingByConversation.delete(taskId)
        const err = new Error('Cancelled by user')
        err.name = 'AbortError'
        reject(err)
        return
      }

      const onAbort = (): void => {
        this.pendingByConversation.delete(taskId)
        const err = new Error('Cancelled by user')
        err.name = 'AbortError'
        reject(err)
      }

      signal?.addEventListener('abort', onAbort, { once: true })

      const annotatedToolCalls = needsApproval.map((toolCall) => ({
        ...toolCall,
        annotations: annotationsByName.get(toolCall.function.name),
        shell: shellReviews.get(toolCall.id),
        reviewReason: verdicts?.get(toolCall.id)?.reason || undefined,
      }))

      this.eventBus.emit('hitl:request', {
        taskId,
        conversationId,
        toolCalls: annotatedToolCalls,
        resolve: (result: ApprovalResult) => {
          this.pendingByConversation.delete(taskId)
          signal?.removeEventListener('abort', onAbort)
          resolve(result.approved ? result : {
            ...result,
            refusals: needsApproval.map((tc) => ({ callId: tc.id, by: 'user' })),
          })
        }
      })
    }))
  }

  /** Add session-scoped auto-approval for specific tools in a conversation. */
  addSessionApproval(conversationId: string, toolNames: string[]): void {
    let set = this.sessionApprovals.get(conversationId)
    if (!set) {
      set = this.loadSessionApprovals(conversationId)
      this.sessionApprovals.set(conversationId, set)
    }
    const now = Date.now()
    const db = getDb()
    const stmt = db.prepare(
      'INSERT OR REPLACE INTO session_tool_approvals (conversation_id, tool_name, created_at) VALUES (?, ?, ?)'
    )
    for (const name of toolNames) {
      set.add(name)
      stmt.run(conversationId, name, now)
    }
  }

  /** Clear all session approvals for a conversation. */
  clearSessionApprovals(conversationId: string): void {
    this.sessionApprovals.delete(conversationId)
    getDb().prepare('DELETE FROM session_tool_approvals WHERE conversation_id = ?').run(conversationId)
  }

  private getSessionApprovals(conversationId: string): Set<string> {
    let set = this.sessionApprovals.get(conversationId)
    if (!set) {
      set = this.loadSessionApprovals(conversationId)
      this.sessionApprovals.set(conversationId, set)
    }
    return set
  }

  private loadSessionApprovals(conversationId: string): Set<string> {
    const rows = getDb()
      .prepare('SELECT tool_name FROM session_tool_approvals WHERE conversation_id = ?')
      .all(conversationId) as { tool_name: string }[]

    return new Set(rows.map((row) => row.tool_name))
  }
}

let hitlGateInstance: HITLGate | null = null

export function getHITLGate(): HITLGate {
  if (!hitlGateInstance) {
    hitlGateInstance = new HITLGate()
  }
  return hitlGateInstance
}
