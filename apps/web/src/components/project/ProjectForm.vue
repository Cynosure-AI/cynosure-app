<script setup lang="ts">
import { computed } from 'vue'
import { Icon } from '@iconify/vue'
import AdvancedSection from '../shared/AdvancedSection.vue'
import AgentSelect from '../shared/AgentSelect.vue'
import FolderBrowseButton from '../shared/FolderBrowseButton.vue'
import FormField from '../shared/FormField.vue'
import SelectField from '../shared/SelectField.vue'
import TextAreaField from '../shared/TextAreaField.vue'
import TextField from '../shared/TextField.vue'
import type { SelectOption } from '../shared/select'
import { useAgentDefinitionsStore } from '../../stores/agent-definitions.store'
import { useChatStore } from '../../stores/chat.store'
import { DEFAULT_PROJECT_ICON, PROJECT_COLORS, PROJECT_ICONS } from '../../utils/project-format'
import { useCynoStore } from '../../stores/cyno.store'

const cyno = useCynoStore()

export interface ProjectDraft {
  name: string
  description: string
  instructions: string
  rootPath: string
  defaultAgentId: string
  color: string
  icon: string
  /** Memory folder id; '' means none. Ignored while `createMemoryFolder` is set. */
  memoryFolderId: string
  /** Create and link `Projects/<name>`. */
  createMemoryFolder: boolean
}

const props = defineProps<{
  showInstructions?: boolean
}>()

const draft = defineModel<ProjectDraft>({ required: true })

const agentDefs = useAgentDefinitionsStore()
const chatStore = useChatStore()

const CREATE_FOLDER = 'create'

const memoryFolderOptions = computed<SelectOption[]>(() => [
  { value: CREATE_FOLDER, label: `New folder: Projects/${draft.value.name.trim() || '…'}`, iconName: 'lucide:folder-plus' },
  { value: '', label: 'No memory folder', iconName: 'lucide:circle-off' },
  // The memory root would make all memory part of the project.
  ...chatStore.memoryFolders.filter((folder) => !folder.isUncategorized || folder.id === draft.value.memoryFolderId).map((folder) => ({
    value: folder.id,
    label: folder.folderPath || folder.name,
    iconName: 'lucide:folder',
  })),
])

const memoryFolderChoice = computed({
  get: () => draft.value.createMemoryFolder ? CREATE_FOLDER : draft.value.memoryFolderId,
  set: (choice) => {
    draft.value.createMemoryFolder = choice === CREATE_FOLDER
    draft.value.memoryFolderId = choice === CREATE_FOLDER ? '' : choice
  },
})
</script>

<template>
  <div class="space-y-4">
    <FormField label="Name">
      <TextField
        v-model="draft.name"
        required
        maxlength="80"
        placeholder="e.g. Website relaunch"
      />
    </FormField>

    <FormField label="Description">
      <TextAreaField
        v-model="draft.description"
        rows="2"
        placeholder="One or two sentences about the goal"
      />
    </FormField>

    <FormField
      v-if="props.showInstructions"
      label="Instructions"
      hint="Every chat, sub-agent and schedule in this project follows these."
    >
      <TextAreaField
        v-model="draft.instructions"
        mono
        rows="6"
        placeholder="Conventions, tone, constraints, links the agents should know about…"
      />
    </FormField>

    <FormField
      label="Project folder"
      optional
      hint="File tools in this project can use this folder without asking, and shell commands start there."
    >
      <div class="flex gap-2">
        <TextField
          v-model="draft.rootPath"
          mono
          placeholder="Absolute folder path"
          class="flex-1"
        />
        <FolderBrowseButton
          :initial-path="draft.rootPath"
          @select="draft.rootPath = $event"
        />
      </div>
    </FormField>

    <div class="grid gap-4 sm:grid-cols-2">
      <FormField label="Default agent">
        <AgentSelect
          v-model="draft.defaultAgentId"
          :agents="agentDefs.agents"
          include-default
          :default-label="cyno.name"
          :default-img-src="cyno.brandIconUrl"
          agents-group-label="Agents"
        />
      </FormField>

      <FormField
        label="Memory folder"
        hint="Agents keep what they learn about the project here."
      >
        <SelectField
          v-model="memoryFolderChoice"
          :options="memoryFolderOptions"
          filterable
        />
      </FormField>
    </div>

    <AdvancedSection label="Icon and color">
      <template #summary>
        <Icon
          :icon="draft.icon || DEFAULT_PROJECT_ICON"
          class="h-4 w-4"
          :style="{ color: draft.color || undefined }"
        />
      </template>
      <div>
        <span class="mb-1.5 block text-sm text-ink-secondary">Icon</span>
        <div
          class="grid grid-cols-8 gap-1.5 sm:grid-cols-[repeat(16,minmax(0,1fr))]"
          role="radiogroup"
          aria-label="Project icon"
        >
          <button
            v-for="icon in PROJECT_ICONS"
            :key="icon"
            type="button"
            role="radio"
            :aria-checked="(draft.icon || DEFAULT_PROJECT_ICON) === icon"
            :aria-label="icon.replace('lucide:', '').replace(/-/g, ' ')"
            :title="icon.replace('lucide:', '').replace(/-/g, ' ')"
            class="flex aspect-square items-center justify-center rounded-lg border transition-colors"
            :class="(draft.icon || DEFAULT_PROJECT_ICON) === icon
              ? 'border-transparent'
              : 'border-theme-800 text-ink-muted hover:border-theme-600 hover:text-theme-200'"
            :style="(draft.icon || DEFAULT_PROJECT_ICON) === icon
              ? { color: draft.color, backgroundColor: `color-mix(in srgb, ${draft.color || 'var(--color-accent-500)'} 20%, transparent)` }
              : undefined"
            @click="draft.icon = icon"
          >
            <Icon
              :icon="icon"
              class="h-4 w-4"
            />
          </button>
        </div>
      </div>

      <div>
        <span class="mb-1.5 block text-sm text-ink-secondary">Color</span>
        <div
          class="flex flex-wrap gap-2"
          role="radiogroup"
          aria-label="Project color"
        >
          <button
            v-for="color in PROJECT_COLORS"
            :key="color"
            type="button"
            role="radio"
            :aria-checked="draft.color === color"
            :aria-label="color"
            class="h-7 w-7 rounded-full ring-offset-2 ring-offset-theme-900 transition"
            :class="draft.color === color ? 'ring-2 ring-theme-200' : 'hover:scale-110'"
            :style="{ backgroundColor: color }"
            @click="draft.color = color"
          />
        </div>
      </div>
    </AdvancedSection>
  </div>
</template>
