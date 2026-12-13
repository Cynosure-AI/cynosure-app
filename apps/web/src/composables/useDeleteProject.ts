import type { ProjectDto } from '@shared/types'
import { useProjectsStore } from '../stores/projects.store'
import { askConfirm } from './useConfirm'

/** Asks, then deletes the project. Resolves to whether it is gone. */
export function useDeleteProject() {
  const projectsStore = useProjectsStore()
  return (project: ProjectDto): Promise<boolean> => {
    const tasks = project.openTaskCount ?? 0
    const removed = tasks ? `The project and its ${tasks} open ${tasks === 1 ? 'task' : 'tasks'} are removed.` : 'The project is removed.'
    return askConfirm({
      title: `Delete “${project.name}”?`,
      message: `${removed} Its chats stay in your chat list, and the memory folder stays in Memory.`,
      confirmLabel: 'Delete project',
      tone: 'danger',
      action: () => projectsStore.remove(project.id),
    })
  }
}
