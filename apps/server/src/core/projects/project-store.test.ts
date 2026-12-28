import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { customAlphabet } from 'nanoid'
import { registerActiveExecution, unregisterActiveExecution } from '../chat/active-executions.js'
import { dropRepeatedTurnContext } from '../chat/turn-context.js'
import { briefWarnings, projectSnapshot } from './project-snapshot.js'
import { closeDb, getDb } from '../../db/database.js'
import {
    BriefConflictError,
    createProject,
    createProjectTask,
    deleteProject,
    deleteProjectTask,
    getProject,
    getProjectForConversation,
    listProjectTasks,
    listProjects,
    setConversationProject,
    updateProject,
    updateProjectTask,
} from './project-store.js'
import {
    buildProjectStateMessages,
    getProjectMemoryFolders,
    mergeProjectMemoryScope,
    resolveProjectExecutionContext,
} from './project-context.js'
import { ensureMemoryFolderPath } from '../memory/memory-folder-directories.js'
import { expandMemoryFolderScope, getDefaultMemoryFolder } from '../memory/memory-folder-scope.js'
import { makeProjectTools, missingBriefSections } from './project-tools.js'
import { applyTodoUpdate, closePlanningRun, createPlanningRun, listProjectTaskPlans, listProjectTaskProgress } from '../agent/planning-state.js'
import { diffBriefRevisions, listBriefRevisions, listProjectTimeline } from './project-history.js'
import { listEffectiveFileAccessRoots, resolveFileAccessPath, runInFileAccessScope } from '../tools/builtin/file-access-policy.js'
import { makeShellTool } from '../tools/builtin/shell-tool.js'
import { isSystemAutoApprovedTool } from '../tools/tool-policy.js'

vi.mock('../memory/memory-folder-watcher.js', () => ({ watchMemoryFolder: vi.fn(), stopWatchingMemoryFolder: vi.fn() }))
vi.mock('nanoid', async (importOriginal) => {
    const actual = await importOriginal<typeof import('nanoid')>()
    return { ...actual, customAlphabet: vi.fn((...args: Parameters<typeof actual.customAlphabet>) => vi.fn(actual.customAlphabet(...args))) }
})

// The store creates this generator once, when its module loads.
const taskIdGenerator = vi.mocked(customAlphabet).mock.results[0].value

let sandbox: string
let previousDataDir: string | undefined

beforeEach(async () => {
    closeDb()
    previousDataDir = process.env.CYNOSURE_DATA_DIR
    sandbox = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'cynosure-projects-')))
    process.env.CYNOSURE_DATA_DIR = sandbox
})

afterEach(async () => {
    closeDb()
    if (previousDataDir === undefined) delete process.env.CYNOSURE_DATA_DIR
    else process.env.CYNOSURE_DATA_DIR = previousDataDir
    await fs.rm(sandbox, { recursive: true, force: true })
})

/** A brief in the structure agents must write. */
function structuredBrief(state: string, decisions = '-'): string {
    return `## Goal\nShip v1.\n\n## State\n${state}\n\n## Decisions\n${decisions}\n\n## Next\n-`
}

function insertConversation(id: string, projectId: string | null = null, agentId: string | null = null): void {
    getDb().prepare('INSERT INTO conversations (id, title, agent_id, project_id, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, 'Chat', agentId, projectId, 'chat', Date.now(), Date.now())
}

describe('project store', () => {
    test('creating a project creates a Projects/<name> memory folder by default', () => {
        const project = createProject({ name: 'Garden Planner', description: 'Plan the beds' })
        const folder = getDb().prepare('SELECT name, directory_path FROM memory_folders WHERE id = ?').get(project.memoryFolderId) as { name: string; directory_path: string }
        expect(folder.name).toBe('Garden Planner')
        expect(folder.directory_path.endsWith(path.join('Projects', 'Garden Planner'))).toBe(true)
        expect(createProject({ name: 'No Memory', createMemoryFolder: false }).memoryFolderId).toBeNull()
    })

    function folderPathOf(id: string | null): string | undefined {
        const row = getDb().prepare('SELECT directory_path FROM memory_folders WHERE id = ?').get(id) as { directory_path: string } | undefined
        return row && path.relative(path.join(sandbox, 'data', 'memories'), row.directory_path).split(path.sep).join('/')
    }

    test('a renamed project takes its own memory folder along', async () => {
        const project = createProject({ name: 'Garden' })
        const memoryRoot = path.join(sandbox, 'data', 'memories')
        await fs.writeFile(path.join(memoryRoot, 'Projects', 'Garden', 'Beds.md'), 'Beds')

        const renamed = updateProject(project.id, { name: 'Garden 2027' })!
        expect(renamed.memoryFolderId).toBe(project.memoryFolderId)
        expect(folderPathOf(renamed.memoryFolderId)).toBe('Projects/Garden 2027')
        expect(await fs.readFile(path.join(memoryRoot, 'Projects', 'Garden 2027', 'Beds.md'), 'utf8')).toBe('Beds')
        expect(getDb().prepare('SELECT description FROM memory_folders WHERE id = ?').pluck().get(renamed.memoryFolderId)).toBe('Knowledge for the "Garden 2027" project')

        // A taken name, or a folder the user picked, is left alone; the project is still renamed.
        createProject({ name: 'Orchard' })
        expect(updateProject(project.id, { name: 'Orchard' })!.name).toBe('Orchard')
        expect(folderPathOf(project.memoryFolderId)).toBe('Projects/Garden 2027')
        const picked = ensureMemoryFolderPath(getDb(), 'Areas/Cooking')
        const cooking = createProject({ name: 'Cooking', memoryFolderId: picked.id })
        updateProject(cooking.id, { name: 'Kitchen' })
        expect(folderPathOf(picked.id)).toBe('Areas/Cooking')
    })

    test('creates a memory folder for an existing project, also after its folder was lost', () => {
        const project = createProject({ name: 'Late', createMemoryFolder: false })
        expect(folderPathOf(updateProject(project.id, { createMemoryFolder: true })!.memoryFolderId)).toBe('Projects/Late')

        getDb().prepare("UPDATE projects SET memory_folder_id = 'gone' WHERE id = ?").run(project.id)
        expect(getProject(project.id)!.memoryFolderId).toBeNull()
        expect(folderPathOf(updateProject(project.id, { createMemoryFolder: true })!.memoryFolderId)).toBe('Projects/Late')
    })

    test('an archived project leaves All Memory but keeps its memory for its own chats', () => {
        const project = createProject({ name: 'Finished' })
        ensureMemoryFolderPath(getDb(), 'Projects/Finished/Research')
        const allMemory = () => expandMemoryFolderScope([getDefaultMemoryFolder()!]).map(folder => folder.folderPath)
        expect(allMemory()).toContain('Projects/Finished/Research')

        updateProject(project.id, { archived: true })
        expect(allMemory()).toContain('Projects')
        expect(allMemory().filter(folderPath => folderPath?.startsWith('Projects/Finished'))).toEqual([])
        expect(getProjectMemoryFolders(getProject(project.id)!).map(folder => folder.folderPath)).toEqual(['Projects/Finished', 'Projects/Finished/Research'])

        // An active project that shares the folder keeps it in use.
        const successor = createProject({ name: 'Finished' })
        expect(allMemory()).toContain('Projects/Finished')
        deleteProject(successor.id)
        updateProject(project.id, { archived: false })
        expect(allMemory()).toContain('Projects/Finished/Research')
    })

    test('validates the project directory and canonicalizes it', async () => {
        const dir = path.join(sandbox, 'work')
        await fs.mkdir(dir)
        expect(createProject({ name: 'Dir', rootPath: dir, createMemoryFolder: false }).rootPath).toBe(dir)
        expect(() => createProject({ name: 'Rel', rootPath: 'relative/path' })).toThrow(/absolute/)
        expect(() => createProject({ name: 'Missing', rootPath: path.join(sandbox, 'missing') })).toThrow(/existing folder/)
    })

    test('lists counts and keeps conversations when a project is deleted', () => {
        const project = createProject({ name: 'Counted', createMemoryFolder: false })
        insertConversation('c1', project.id)
        insertConversation('c2')
        setConversationProject('c2', project.id)
        createProjectTask(project.id, { title: 'Open' })
        createProjectTask(project.id, { title: 'Closed', status: 'done' })

        expect(listProjects()[0]).toMatchObject({ id: project.id, conversationCount: 2, openTaskCount: 1 })
        expect(getProjectForConversation('c2')?.id).toBe(project.id)

        expect(deleteProject(project.id)).toBe(true)
        expect(getProject(project.id)).toBeUndefined()
        const rows = getDb().prepare('SELECT project_id FROM conversations ORDER BY id').all() as Array<{ project_id: string | null }>
        expect(rows).toEqual([{ project_id: null }, { project_id: null }])
        expect(getDb().prepare('SELECT COUNT(*) AS n FROM project_tasks').get()).toEqual({ n: 0 })
    })

    test('projects keep an Iconify icon and reject other values', () => {
        const project = createProject({ name: 'Icon', icon: 'lucide:sprout', createMemoryFolder: false })
        expect(project.icon).toBe('lucide:sprout')
        expect(updateProject(project.id, { icon: '' })!.icon).toBe('')
        expect(() => updateProject(project.id, { icon: '<svg onload=x>' })).toThrow(/Iconify/)
    })

    test('archived projects are hidden unless requested', () => {
        const project = createProject({ name: 'Old', createMemoryFolder: false })
        updateProject(project.id, { archived: true })
        expect(listProjects()).toHaveLength(0)
        expect(listProjects({ includeArchived: true })).toHaveLength(1)
    })

    test('tasks track completion time and reject unknown statuses', () => {
        const project = createProject({ name: 'Tasks', createMemoryFolder: false })
        const task = createProjectTask(project.id, { title: 'Write tests' })
        expect(task).toMatchObject({ status: 'todo', completedAt: null, createdBy: 'user' })
        const done = updateProjectTask(project.id, task.id, { status: 'done' })!
        expect(done.completedAt).toBeTypeOf('number')
        expect(updateProjectTask(project.id, task.id, { status: 'todo' })!.completedAt).toBeNull()
        expect(() => updateProjectTask(project.id, task.id, { status: 'later' as never })).toThrow(/Status/)
        expect(() => createProjectTask(project.id, { title: '  ' })).toThrow(/title/)
    })

    test('new task IDs are short and retry collisions across projects', () => {
        const firstProject = createProject({ name: 'First', createMemoryFolder: false })
        const secondProject = createProject({ name: 'Second', createMemoryFolder: false })
        const first = createProjectTask(firstProject.id, { title: 'First task' })
        expect(first.id).toMatch(/^[a-z0-9]{6}$/)

        taskIdGenerator.mockReturnValueOnce(first.id).mockReturnValueOnce('abc123')
        const second = createProjectTask(secondProject.id, { title: 'Second task' })
        expect(second.id).toBe('abc123')
        expect(listProjectTasks(firstProject.id)[0].id).toBe(first.id)
        expect(listProjectTasks(secondProject.id)[0].id).toBe(second.id)
    })

    test('existing long task IDs still work with project tools and work logs', async () => {
        const project = createProject({ name: 'Legacy', createMemoryFolder: false })
        const task = createProjectTask(project.id, { title: 'Existing task' })
        const legacyId = 'dJ5smhkyyUWiThk7KDXvc'
        getDb().prepare('UPDATE project_tasks SET id = ? WHERE id = ?').run(legacyId, task.id)
        insertConversation('legacy-worker', project.id)
        const plan = createPlanningRun('legacy-worker', 'Finish existing task')
        const tools = Object.fromEntries(makeProjectTools({ projectId: project.id, conversationId: 'legacy-worker' }).map((tool) => [tool.name, tool]))

        const listed = JSON.parse((await tools.project_task_list.execute({})).output as string)
        expect(listed[0].id).toBe(legacyId)
        expect((await tools.project_task_update.execute({ taskId: legacyId, status: 'in_progress' })).success).toBe(true)
        expect((await tools.project_task_update.execute({ taskId: legacyId, status: 'done' })).success).toBe(true)
        expect(listProjectTasks(project.id)[0]).toMatchObject({ id: legacyId, status: 'done' })
        expect(listProjectTaskPlans(legacyId)[0].runId).toBe(plan.runId)
    })
})

describe('project execution context', () => {
    const folder = (id: string) => ({ id, name: id, folderPath: id })

    test('merges project memory into run scopes', () => {
        const projectFolders = [folder('project')]
        const assigned = () => [folder('assigned')]
        expect(mergeProjectMemoryScope({ overrides: [], projectFolders, assignedFolders: assigned, isCyno: false })).toEqual([])
        expect(mergeProjectMemoryScope({ overrides: undefined, projectFolders, assignedFolders: assigned, isCyno: true })).toBeUndefined()
        expect(mergeProjectMemoryScope({ overrides: undefined, projectFolders, assignedFolders: assigned, isCyno: false })!.map((f) => f.id))
            .toEqual(['project', 'assigned'])
        expect(mergeProjectMemoryScope({ overrides: [folder('chosen'), folder('project')], projectFolders, assignedFolders: assigned, isCyno: false })!.map((f) => f.id))
            .toEqual(['chosen', 'project'])
        expect(mergeProjectMemoryScope({ overrides: [folder('chosen')], projectFolders: [], assignedFolders: assigned, isCyno: false })!.map((f) => f.id))
            .toEqual(['chosen'])
    })

    test('builds instructions, state, memory scope, and tools for project conversations', () => {
        const project = createProject({ name: 'Launch', instructions: 'Answer in German.', brief: 'Goal: ship v1.' })
        createProjectTask(project.id, { title: 'Draft release notes', status: 'in_progress' })
        insertConversation('in-project', project.id)
        insertConversation('outside')

        expect(resolveProjectExecutionContext('outside')).toBeNull()
        const context = resolveProjectExecutionContext('in-project')!
        expect(context.systemPrompt).toContain('## Project: Launch')
        expect(context.systemPrompt).toContain('Answer in German.')
        expect(context.memoryFolders[0].id).toBe(project.memoryFolderId)
        const disabled = resolveProjectExecutionContext('in-project', undefined, 'worker', { scope: [] })!
        expect(disabled.memoryFolders).toEqual([])
        expect(disabled.systemPrompt).not.toContain('Project knowledge lives')
        const [brief, board] = context.stateMessages
        expect(brief.content).toContain('Goal: ship v1.')
        expect(brief.metadata).toMatchObject({ contextKind: 'project-brief', untrusted: true })
        expect(board.content).toContain('[in_progress] Draft release notes')
        expect(board.metadata).toMatchObject({ contextKind: 'project-state', untrusted: true })
        expect(context.tools.map((tool) => tool.name)).toEqual(['project_brief_update', 'project_task_list', 'project_task_get', 'project_task_create', 'project_task_update'])
        expect(context.tools.every((tool) => isSystemAutoApprovedTool(tool.name))).toBe(true)
    })

    test('an empty project asks the agent to write a brief', () => {
        const project = createProject({ name: 'Empty', createMemoryFolder: false })
        expect(buildProjectStateMessages(project)[0].content).toContain('brief is empty')
    })

    test('project tools update the brief and board and broadcast changes', async () => {
        const project = createProject({ name: 'Tools', createMemoryFolder: false })
        insertConversation('conv', project.id)
        const broadcast = vi.fn()
        const tools = Object.fromEntries(makeProjectTools({ projectId: project.id, conversationId: 'conv', broadcast }).map((tool) => [tool.name, tool]))

        expect((await tools.project_brief_update.execute({ brief: structuredBrief('New state') })).success).toBe(true)
        expect(getProject(project.id)?.brief).toBe(structuredBrief('New state'))
        expect(getProject(project.id)?.briefUpdatedAt).toBeTypeOf('number')

        const created = JSON.parse((await tools.project_task_create.execute({ title: 'Follow up', notes: 'Call the vendor' })).output as string)
        // The creating chat is not the one working on the task until it starts it.
        expect(listProjectTasks(project.id)[0]).toMatchObject({ title: 'Follow up', createdBy: 'agent', conversationId: null })
        const started = JSON.parse((await tools.project_task_create.execute({ title: 'Start now', status: 'in_progress' })).output as string)
        expect(listProjectTasks(project.id).find((task) => task.id === started.id)?.conversationId).toBe('conv')
        expect((await tools.project_task_update.execute({ taskId: started.id, status: 'done' })).success).toBe(true)
        expect((await tools.project_task_update.execute({ taskId: created.id, status: 'in_progress' })).success).toBe(true)
        expect(listProjectTasks(project.id).find((task) => task.id === created.id)?.conversationId).toBe('conv')
        expect((await tools.project_task_update.execute({ taskId: created.id, status: 'done' })).success).toBe(true)
        expect(JSON.parse((await tools.project_task_list.execute({})).output as string)).toEqual([])
        expect((await tools.project_task_update.execute({ taskId: 'missing', status: 'done' })).success).toBe(false)
        expect(broadcast).toHaveBeenCalledWith('project:updated', { id: project.id })
        expect(broadcast).toHaveBeenCalledWith('project:tasks-updated', { projectId: project.id })
    })
    test('a run that moves a task saves its todo list to the task work log', async () => {
        const project = createProject({ name: 'Work log', createMemoryFolder: false })
        insertConversation('worker', project.id)
        const task = createProjectTask(project.id, { title: 'Write report' })
        const untouched = createProjectTask(project.id, { title: 'Later' })
        const tools = Object.fromEntries(makeProjectTools({ projectId: project.id, conversationId: 'worker' }).map((tool) => [tool.name, tool]))

        // No running plan yet: nothing to link.
        await tools.project_task_update.execute({ taskId: task.id, status: 'in_progress' })
        expect(listProjectTaskPlans(task.id)).toEqual([])

        const plan = createPlanningRun('worker', 'Write the report')
        applyTodoUpdate(plan.runId, { tasks: [{ title: 'Gather data', status: 'completed' }, { title: 'Draft', status: 'in_progress' }] })
        await tools.project_task_update.execute({ taskId: task.id, notes: 'Renaming is not work' })
        expect(listProjectTaskPlans(task.id)).toEqual([])
        await tools.project_task_update.execute({ taskId: task.id, status: 'blocked', blockedReason: 'Waiting for numbers' })
        await tools.project_task_update.execute({ taskId: task.id, status: 'blocked' })
        closePlanningRun(plan.runId, 'error', { error: 'Waiting for numbers' })

        const log = listProjectTaskPlans(task.id)
        expect(log).toHaveLength(1)
        expect(log[0]).toMatchObject({
            runId: plan.runId,
            conversationId: 'worker',
            status: 'error',
            objective: 'Write the report',
            items: [
                { title: 'Gather data', status: 'completed' },
                { title: 'Draft', status: 'blocked', note: 'Waiting for numbers' },
            ],
        })
        expect(listProjectTaskPlans(untouched.id)).toEqual([])
        // The board shows the newest run's step count; tasks no run touched have none.
        expect(Object.fromEntries(listProjectTaskProgress(project.id))).toEqual({
            [task.id]: { runId: plan.runId, status: 'error', completed: 1, total: 2 },
        })

        // Deleting the conversation removes its plans from the log.
        getDb().prepare('DELETE FROM conversations WHERE id = ?').run('worker')
        expect(listProjectTaskPlans(task.id)).toEqual([])
        expect(listProjectTaskProgress(project.id).size).toBe(0)
    })

    test('a brief update from a stale view is rejected with the current brief, and the retry succeeds', async () => {
        const project = createProject({ name: 'Race', brief: 'Goal: v1.', createMemoryFolder: false })
        insertConversation('slow', project.id)
        const [briefTool] = makeProjectTools({ projectId: project.id, conversationId: 'slow', seenBrief: project.brief })

        // Dream (or another chat) updates the brief while this run still holds the old one.
        updateProject(project.id, { brief: 'Goal: v1. Decided: Postgres.' }, { source: 'dream' })

        const conflict = await briefTool.execute({ brief: structuredBrief('Shipped the API.') })
        expect(conflict.success).toBe(false)
        expect(conflict.output).toContain('Decided: Postgres.')
        expect(getProject(project.id)?.brief).toBe('Goal: v1. Decided: Postgres.')

        // The conflict showed the model the current brief, so a merged retry goes through, as do follow-ups.
        expect((await briefTool.execute({ brief: structuredBrief('Shipped the API.', 'Postgres.') })).success).toBe(true)
        expect((await briefTool.execute({ brief: structuredBrief('Shipped the API and docs.', 'Postgres.') })).success).toBe(true)
        expect(getProject(project.id)?.brief).toBe(structuredBrief('Shipped the API and docs.', 'Postgres.'))
    })

    test('user brief saves with a stale base are rejected', () => {
        const project = createProject({ name: 'Editor', brief: 'Old.', createMemoryFolder: false })
        updateProject(project.id, { brief: 'Agent update.' }, { source: 'ai' })

        expect(() => updateProject(project.id, { brief: 'My edit.', expectedBrief: 'Old.' })).toThrow(BriefConflictError)
        expect(getProject(project.id)?.brief).toBe('Agent update.')
        expect(updateProject(project.id, { brief: 'My edit.', expectedBrief: 'Agent update.' })?.brief).toBe('My edit.')
        // Saves that leave the brief alone never conflict.
        expect(updateProject(project.id, { name: 'Renamed', brief: 'My edit.', expectedBrief: 'stale' })?.name).toBe('Renamed')
    })
})

describe('project brief rules', () => {
    test('agent briefs need the Goal, State, Decisions, and Next sections', async () => {
        const project = createProject({ name: 'Structured', brief: 'Old.', createMemoryFolder: false })
        const [briefTool] = makeProjectTools({ projectId: project.id, conversationId: 'conv' })

        const rejected = await briefTool.execute({ brief: '## Goal\nShip.\n\nToday\'s headlines: …' })
        expect(rejected.success).toBe(false)
        expect(rejected.output).toContain('Missing: State, Decisions, Next')
        expect(rejected.output).toContain('## Decisions')
        expect(getProject(project.id)?.brief).toBe('Old.')
        expect(missingBriefSections(structuredBrief('ok'))).toEqual([])
        expect(missingBriefSections('# goal\n### state\n## Decisions\n## Next steps')).toEqual([])
        expect(missingBriefSections('# Goal\nState: fine\n## Decisions\n## Nextcloud')).toEqual(['State', 'Next'])
    })
})

describe('agent brief limits', () => {
    test('agents cannot save long briefs or task IDs, while the user can', async () => {
        const project = createProject({ name: 'Limits', createMemoryFolder: false })
        const task = createProjectTask(project.id, { title: 'Ship the API' })
        const [briefTool] = makeProjectTools({ projectId: project.id, conversationId: 'conv' })
        const long = structuredBrief('x'.repeat(4000))

        const rejected = await briefTool.execute({ brief: `${long}\nSee ${task.id}.` })
        expect(rejected.success).toBe(false)
        expect(rejected.output).toContain('at most 2,500 characters')
        expect(rejected.output).toContain(`${task.id} (Ship the API)`)
        expect(getProject(project.id)?.brief).toBe('')
        expect(updateProject(project.id, { brief: long })?.brief).toBe(long)
        expect((await briefTool.execute({ brief: structuredBrief('The API is next.') })).success).toBe(true)
    })
})

describe('project lead', () => {
    test('Cyno leads projects; specialist agents get the plain project prompt', () => {
        const project = createProject({ name: 'Lead', createMemoryFolder: false })
        insertConversation('lead-chat', project.id)

        expect(resolveProjectExecutionContext('lead-chat', undefined, undefined, { lead: true })!.systemPrompt).toContain('### Your role: project lead')
        expect(resolveProjectExecutionContext('lead-chat', undefined, 'researcher')!.systemPrompt).not.toContain('project lead')
    })
})

describe('project directory access', () => {
    test('file access and the shell default to the project directory only for project conversations', async () => {
        const dir = path.join(sandbox, 'repo')
        await fs.mkdir(dir)
        await fs.writeFile(path.join(dir, 'notes.txt'), 'hi')
        const project = createProject({ name: 'Repo', rootPath: dir, createMemoryFolder: false })
        insertConversation('inside', project.id)
        insertConversation('outside')

        expect(runInFileAccessScope('inside', () => listEffectiveFileAccessRoots())).toContain(dir)
        expect(runInFileAccessScope('outside', () => listEffectiveFileAccessRoots())).not.toContain(dir)
        await expect(runInFileAccessScope('inside', () => resolveFileAccessPath(path.join(dir, 'notes.txt')))).resolves.toBe(path.join(dir, 'notes.txt'))
        await expect(runInFileAccessScope('outside', () => resolveFileAccessPath(path.join(dir, 'notes.txt')))).rejects.toThrow(/Access denied/)

        const shell = makeShellTool({ projectDir: dir })
        const result = await shell.execute({ command: process.platform === 'win32' ? 'cd' : 'pwd', explanation: 'Print the working directory' })
        expect(String(result.output)).toContain(dir)
    })
})

describe('project history', () => {
    test('records who changed the brief and diffs revisions', async () => {
        const project = createProject({ name: 'History', brief: 'Goal: plant tomatoes.', createMemoryFolder: false })
        insertConversation('chat-1', project.id)
        const tools = Object.fromEntries(makeProjectTools({ projectId: project.id, conversationId: 'chat-1', agentId: 'agent-x' }).map((tool) => [tool.name, tool]))
        await tools.project_brief_update.execute({ brief: structuredBrief('Plant peppers.') })
        await tools.project_brief_update.execute({ brief: structuredBrief('Plant peppers.') })

        const revisions = listBriefRevisions(project.id)
        expect(revisions.map(({ revisionNumber, source, isCurrent }) => ({ revisionNumber, source, isCurrent }))).toEqual([
            { revisionNumber: 2, source: 'ai', isCurrent: true },
            { revisionNumber: 1, source: 'user', isCurrent: false },
        ])
        expect(revisions[0]).toMatchObject({ conversationId: 'chat-1', agentId: 'agent-x' })

        const changes = diffBriefRevisions(project.id, revisions[0].id)!
        expect(changes.filter((part) => part.type === 'removed').map((part) => part.text).join('')).toContain('tomatoes')
        expect(changes.filter((part) => part.type === 'added').map((part) => part.text).join('')).toContain('peppers')
        expect(diffBriefRevisions(project.id, revisions[1].id)!.every((part) => part.type !== 'removed')).toBe(true)
    })

    test('the timeline merges brief revisions, task changes, and chats, newest first', () => {
        const project = createProject({ name: 'Timeline', createMemoryFolder: false })
        insertConversation('chat-1', project.id)
        const task = createProjectTask(project.id, { title: 'Buy soil' })
        updateProjectTask(project.id, task.id, { sortOrder: 5 })
        updateProjectTask(project.id, task.id, { status: 'done' }, { source: 'ai', conversationId: 'chat-1' })
        updateProject(project.id, { brief: 'Soil bought.' })

        const kinds = listProjectTimeline(project.id).map((entry) => entry.kind)
        expect(kinds.sort()).toEqual(['brief', 'chat_started', 'task_created', 'task_updated'])
        const done = listProjectTimeline(project.id).find((entry) => entry.kind === 'task_updated')
        expect(done).toMatchObject({ fromStatus: 'todo', toStatus: 'done', source: 'ai', conversationTitle: 'Chat' })
    })
})


describe('project handoffs', () => {
    test('delegates inherit project memory within the parent selection, including off', () => {
        const project = createProject({ name: 'Scope' })
        const folders = getProjectMemoryFolders(project)
        const extra = { id: 'outside', name: 'Outside' }
        const defaults = { overrides: undefined, projectFolders: folders, assignedFolders: () => [], isCyno: false }
        expect(mergeProjectMemoryScope(defaults)).toEqual(folders)
        expect(mergeProjectMemoryScope({ ...defaults, parentScope: [] })).toEqual([])
        expect(mergeProjectMemoryScope({ ...defaults, parentScope: folders, assignedFolders: () => [extra] })).toEqual(folders)
        expect(mergeProjectMemoryScope({ ...defaults, overrides: [extra] })).toEqual([extra])
    })

    test('pins a requested task, marks short previews and reconciles stale references even in a newer brief', () => {
        const project = createProject({ name: 'Fresh' })
        for (let i = 0; i < 16; i++) createProjectTask(project.id, { title: 'Earlier ' + i })
        const late = createProjectTask(project.id, { title: 'Read this', notes: 'x'.repeat(250) })
        const done = createProjectTask(project.id, { title: 'Last milestone', status: 'done' })
        const current = updateProject(project.id, { brief: structuredBrief('Task ' + done.id + ' in progress. Task z9zz99 missing.') })!
        const snapshot = projectSnapshot(current, 'id=' + late.id)
        expect(snapshot.board.open).toHaveLength(15)
        expect(snapshot.routing.tasks[0].title).toBe('Read this')
        expect(snapshot.state).toContain('notes truncated')
        expect(snapshot.state).toContain('Last milestone')
        expect(snapshot.state).toContain(`${done.id} (done), z9zz99 (unknown)`)
    })

    test('a moved task sends the board again but not the unchanged brief', () => {
        const project = createProject({ name: 'Split', brief: structuredBrief('Stable.'), createMemoryFolder: false })
        const task = createProjectTask(project.id, { title: 'Move me' })
        const current = () => buildProjectStateMessages(getProject(project.id)!)
        const earlier = current().map((message) => ({ ...message, metadata: { ...message.metadata, replayed: true } }))
        expect(dropRepeatedTurnContext([...earlier, ...current()])).toHaveLength(2)

        updateProjectTask(project.id, task.id, { status: 'done' })
        const sent = dropRepeatedTurnContext([...earlier, ...current()]).slice(2)
        expect(sent.map((message) => message.metadata?.contextKind)).toEqual(['project-state'])
        // A task change alone is no reason for an agent to rewrite the brief.
        expect(sent[0].content).not.toContain('update the brief')
    })

    test('only real task IDs count as references, also those of deleted tasks', () => {
        const project = createProject({ name: 'References', createMemoryFolder: false })
        const open = createProjectTask(project.id, { title: 'Still open' })
        const gone = createProjectTask(project.id, { title: 'Removed' })
        deleteProjectTask(project.id, gone.id)
        expect(briefWarnings(project.id, 'Uses `base64`, `sha256` and `oauth2` on `node22`; the task node22 covers it.')).toEqual([])
        expect(briefWarnings(project.id, `See \`${open.id}\` and \`${gone.id}\`.`)).toEqual([`The brief refers to outdated tasks by ID: ${gone.id} (deleted).`])
    })

    test('guards notes, competing claims and completion across chats', async () => {
        const project = createProject({ name: 'Claims' })
        for (const id of ['one', 'two']) insertConversation(id, project.id)
        const task = createProjectTask(project.id, { title: 'Verify', notes: 'x'.repeat(400), acceptanceCriteria: 'Tests pass' })
        const worker = (conversationId: string) => Object.fromEntries(makeProjectTools({ projectId: project.id, conversationId }).map(tool => [tool.name, tool]))
        const one = worker('one')
        const two = worker('two')
        const claim = { taskId: task.id, status: 'in_progress' }
        expect((await one.project_task_update.execute({ ...claim, notes: 'lost' })).success).toBe(false)
        expect((await one.project_task_update.execute(claim)).success).toBe(true)
        expect((await two.project_task_update.execute(claim)).success).toBe(false)
        expect(() => updateProjectTask(project.id, task.id, { expectedUpdatedAt: task.updatedAt, notes: 'stale' })).toThrow(/changed/)
        const details = await two.project_task_get.execute({ taskId: task.id })
        expect(JSON.parse(String(details.output))).toMatchObject({ notes: task.notes, acceptanceCriteria: 'Tests pass', attachments: [], workLog: [] })
        registerActiveExecution({ id: 'run', origin: 'chat', conversationId: 'one', agentId: null, model: null, startedAt: Date.now() }, new AbortController())
        try {
            expect((await two.project_task_update.execute({ ...claim, takeover: true })).success).toBe(false)
        } finally { unregisterActiveExecution('run') }
        expect((await two.project_task_update.execute({ ...claim, takeover: true })).success).toBe(true)
        expect((await two.project_task_update.execute({ taskId: task.id, status: 'done', completionSummary: 'All passed' })).success).toBe(true)
        expect(listProjectTasks(project.id)[0]).toMatchObject({ notes: task.notes, completionSummary: 'All passed', conversationId: 'two' })
        const outside = createProjectTask(createProject({ name: 'Other' }).id, { title: 'Other task' })
        expect((await two.project_task_get.execute({ taskId: outside.id })).success).toBe(false)
    })
})
