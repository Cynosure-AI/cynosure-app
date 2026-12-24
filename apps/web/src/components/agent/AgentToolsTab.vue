<script setup lang="ts">
import { computed, useId } from 'vue'
import type { AgentDefinition } from '../../api/types'
import { useAgentHealthStore } from '../../stores/agent-health.store'
import { Icon } from '@iconify/vue'
import ToolSelector from '../shared/ToolSelector.vue'
import AdvancedSection from '../shared/AdvancedSection.vue'
import { memoryAutomaticToolStates } from '../../utils/internal-tools'
import { DIRECT_TOOL_SELECTION_LIMIT } from '@shared/runtime-limits'

const props = defineProps<{ agent: AgentDefinition }>()
const emit = defineEmits<{ update: [field: string, value: unknown] }>()

const agentHealth = useAgentHealthStore()

const modeName = useId()
const modes = [
  { automatic: true, label: 'Automatic (recommended)', description: 'Finds the right tools for each message, out of everything you have installed.' },
  { automatic: false, label: 'Only tools I choose', description: 'Uses nothing but the tools you select, plus built-in helpers such as memory.' },
]

const hasMemoryScope = computed(() => (props.agent.memoryFolders?.length ?? 0) > 0)
const hasSelectableExecutionTools = computed(() => props.agent.tools.length > 0 || props.agent.autoToolRouting)
const usesSelectionCapRouting = computed(() => props.agent.tools.length > DIRECT_TOOL_SELECTION_LIMIT)

const automaticToolStates = computed(() => ({
  todo_update: {
    active: hasSelectableExecutionTools.value,
    criteria: 'visible execution tools',
  },
  ask_user: {
    active: true,
    criteria: 'chats and messaging channels; not scheduled runs or sub-agents',
  },
  ...memoryAutomaticToolStates(hasMemoryScope.value),
  session_content_grep: {
    active: false,
    criteria: 'tool output saved as session content or file attachment in the chat',
  },
  session_content_read: {
    active: false,
    criteria: 'tool output saved as session content or file attachment in the chat',
  },
  expand_available_toolset: {
    active: props.agent.autoToolRouting || usesSelectionCapRouting.value,
    criteria: `auto tool mode enabled or more than ${DIRECT_TOOL_SELECTION_LIMIT} tools selected`,
  },
  spawn_subagent: {
    active: (props.agent.subAgents?.length ?? 0) > 0,
    criteria: 'sub-agent selected',
  },
  continue_subagent: {
    active: (props.agent.subAgents?.length ?? 0) > 0,
    criteria: 'sub-agent selected',
  },
}))

const missingTools = computed(() => agentHealth.validate(props.agent).tools)

function removeMissing() {
  const missing = new Set(missingTools.value)
  emit('update', 'tools', props.agent.tools.filter(t => !missing.has(t)))
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div
      class="grid gap-2 sm:grid-cols-2"
      role="radiogroup"
      aria-label="How this agent gets its tools"
    >
      <label
        v-for="mode in modes"
        :key="mode.label"
        class="flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-accent-500"
        :class="agent.autoToolRouting === mode.automatic
          ? 'border-accent-500 bg-accent-500/10'
          : 'border-theme-700 bg-theme-800/80 hover:border-theme-500'"
      >
        <input
          type="radio"
          class="mt-0.5"
          :name="modeName"
          :checked="agent.autoToolRouting === mode.automatic"
          @change="emit('update', 'autoToolRouting', mode.automatic)"
        >
        <span class="min-w-0">
          <span class="block text-sm font-medium text-theme-200">{{ mode.label }}</span>
          <span class="mt-0.5 block text-xs leading-relaxed text-ink-muted">{{ mode.description }}</span>
        </span>
      </label>
    </div>

    <!-- Missing tools warning -->
    <div
      v-if="missingTools.length"
      class="shrink-0 rounded-lg border border-status-warning/30 bg-status-warning/5 px-4 py-3"
    >
      <div class="flex items-start gap-2">
        <Icon
          icon="lucide:alert-triangle"
          class="w-4 h-4 text-status-warning shrink-0 mt-0.5"
        />
        <div class="flex-1 min-w-0">
          <p class="text-xs font-medium text-status-warning">
            {{ missingTools.length }} assigned tool{{ missingTools.length > 1 ? 's' : '' }} unavailable
          </p>
          <p class="text-xs text-status-warning mt-0.5">
            These tools are assigned to the agent but no longer found in any MCP server or built-in tools.
          </p>
          <div class="mt-2 flex flex-wrap gap-1.5">
            <span
              v-for="name in missingTools"
              :key="name"
              class="inline-flex max-w-full items-center gap-1 break-all px-2 py-0.5 rounded bg-status-warning/10 text-xs font-mono text-status-warning"
            >
              <Icon
                icon="lucide:unplug"
                class="w-3 h-3"
              />
              {{ name }}
            </span>
          </div>
          <button
            class="hit-area mt-2.5 text-xs font-medium text-status-warning hover:underline transition-colors flex items-center gap-1"
            @click="removeMissing"
          >
            <Icon
              icon="lucide:trash-2"
              class="w-3 h-3"
            />
            Remove unavailable tools
          </button>
        </div>
      </div>
    </div>

    <AdvancedSection
      v-if="agent.autoToolRouting"
      label="Always include certain tools"
      :summary="agent.tools.length ? `${agent.tools.length} selected` : ''"
    >
      <p class="px-1 text-xs leading-relaxed text-ink-muted">
        Selected tools are ready in every message. The agent still finds all others by itself.
      </p>
      <ToolSelector
        :model-value="agent.tools"
        :automatic-tool-states="automaticToolStates"
        @update:model-value="emit('update', 'tools', $event)"
      />
    </AdvancedSection>
    <template v-else>
      <p
        v-if="usesSelectionCapRouting"
        class="px-1 text-xs leading-relaxed text-ink-muted"
      >
        More than {{ DIRECT_TOOL_SELECTION_LIMIT }} tools are selected, so the agent gets the fitting ones from your selection for each message.
      </p>
      <ToolSelector
        :model-value="agent.tools"
        :automatic-tool-states="automaticToolStates"
        @update:model-value="emit('update', 'tools', $event)"
      />
    </template>
  </div>
</template>
