import { isPlanningToolName } from './builtin/planning-tools.js'
import { TOOL_SEARCH_TOOL_NAME } from './builtin/expand-available-toolset.js'
import { isMemoryReadToolName } from './builtin/memory-tools.js'
import { isSessionContentToolName } from './builtin/session-content-tool-names.js'
import { isConversationHistoryToolName } from './builtin/conversation-history-tool-names.js'
import type { ToolBehaviorAnnotations } from '../gateway/providers/base.provider.js'
import { isProjectToolName } from '../projects/project-tools.js'
import { isArtifactToolName } from '../artifacts/artifact-tools.js'
import { ASK_USER_TOOL_NAME } from './builtin/ask-user-name.js'
import { MANAGE_MCP_TOOL_NAME } from './builtin/manage-mcp-name.js'

const SHELL_NAMESPACE = 'builtin:shell'

/**
 * Tool policy lives here so approval and UI visibility decisions use the same
 * vocabulary. Keep these predicates small: they describe behavior, not storage
 * or execution mechanics.
 */

export function isSubAgentDelegationTool(toolName: string): boolean {
  return toolName === 'spawn_subagent' || toolName === 'continue_subagent'
}

export function isInternalTool(toolName: string): boolean {
  return (
    toolName === TOOL_SEARCH_TOOL_NAME ||
    toolName === ASK_USER_TOOL_NAME ||
    isSubAgentDelegationTool(toolName) ||
    isPlanningToolName(toolName) ||
    isMemoryReadToolName(toolName) ||
    isSessionContentToolName(toolName) ||
    isConversationHistoryToolName(toolName)
  )
}

export function isSystemAutoApprovedTool(toolName: string): boolean {
  // Project tools only change the project's own brief and task board; artifact
  // tools only change artifacts, which keep every earlier version.
  return isInternalTool(toolName) || isProjectToolName(toolName) || isArtifactToolName(toolName)
}

/**
 * MCP behavior hints provide the default only when the user has not saved an
 * explicit choice. A read-only declaration is accepted unless the server also
 * marks the tool destructive, which is treated conservatively as conflicting.
 */
export function isAnnotationAutoApprovedTool(annotations?: ToolBehaviorAnnotations): boolean {
  return annotations?.readOnlyHint === true && annotations.destructiveHint !== true
}

/**
 * Tools a Read Only chat may use: tools that declare themselves read-only,
 * internal tools, which only touch the run's own state (plans, questions to the user, tool discovery,
 * memory, session content and past conversation reads, delegation to sub-agents that inherit the mode),
 * project tools for keeping the brief and task board current, and artifact
 * tools, which only add versions to Cynosure artifacts.
 */
export function isReadOnlyModeTool(tool: { name: string; annotations?: ToolBehaviorAnnotations }): boolean {
  return isSystemAutoApprovedTool(tool.name) || isAnnotationAutoApprovedTool(tool.annotations)
}

/**
 * Tools offered in a Read Only chat. The shell is one of them, because the
 * approval gate lets only commands through that it recognizes as read-only.
 */
export function isOfferedInReadOnlyMode(tool: { name: string; annotations?: ToolBehaviorAnnotations; namespaceId?: string }): boolean {
  return tool.namespaceId === SHELL_NAMESPACE || isReadOnlyModeTool(tool)
}

/**
 * Calls an Auto chat runs without a review: native file tools unless they
 * delete or overwrite, and other tools that explicitly declare themselves
 * non-destructive and local. A tool that reaches other services is reviewed
 * even when it destroys nothing, since sending a message cannot be undone.
 */
export function isAutoModeTool(
  tool: { name: string; annotations?: ToolBehaviorAnnotations; namespaceId?: string; originalName?: string },
  args: Record<string, unknown>,
): boolean {
  if (isReadOnlyModeTool(tool)) return true
  if (tool.namespaceId === SHELL_NAMESPACE) return false
  if (tool.namespaceId === 'builtin:files') {
    return (tool.originalName || tool.name) !== 'file_delete' && args.overwrite !== true
  }
  return tool.annotations?.readOnlyHint === false
    && tool.annotations.destructiveHint === false
    && tool.annotations.openWorldHint === false
}

/** Installing an MCP server gives the assistant new tools and runs new code, so only the user can approve it. */
export function needsUserApproval(toolName: string): boolean {
  return toolName === MANAGE_MCP_TOOL_NAME
}
