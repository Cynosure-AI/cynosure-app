<script setup lang="ts">
/** The tab below the composer with what is set up for this chat. */
import { computed, ref, watch } from 'vue'
import { useChatStore } from '../../../stores/chat.store'
import { useProjectsStore } from '../../../stores/projects.store'
import type { ProjectDto } from '@shared/types'
import type { ComposerChip as Chip, ComposerChipTarget } from '../../../composables/useComposerChips'
import { Icon } from '@iconify/vue'
import ProjectIcon from '../../project/ProjectIcon.vue'
import ComposerChip from './ComposerChip.vue'

const props = withDefaults(defineProps<{
  project?: ProjectDto | null
  chips: Chip[]
  /** Names of the changed settings "Reset all" puts back; empty hides it. */
  resettable?: string[]
}>(), { project: null, resettable: () => [] })
const emit = defineEmits<{ open: [target: ComposerChipTarget, toolNamespace?: string]; reset: [] }>()

const hasSettings = computed(() => props.chips.length > 0 || props.resettable.length > 0)

const chatStore = useChatStore()
const projectsStore = useProjectsStore()
const error = ref('')
const removing = ref(false)
watch(() => chatStore.activeProjectId, () => { error.value = '' })

/** The scrollbar is hidden, so a plain mouse wheel moves the row too. */
function scrollSideways(event: WheelEvent): void {
  const row = event.currentTarget as HTMLElement
  if (event.deltaX || row.scrollWidth <= row.clientWidth) return
  row.scrollLeft += event.deltaY
  event.preventDefault()
}

async function removeProject(): Promise<void> {
  error.value = ''
  removing.value = true
  try {
    await chatStore.setConversationProject(null)
    void projectsStore.load().catch(() => undefined)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    removing.value = false
  }
}
</script>

<template>
  <div
    class="composer-tabs relative z-1 ml-4 mt-0.5 flex h-6.5 max-w-[calc(100%-2rem)] items-center text-xs text-theme-200"
    :class="chips.length ? 'w-full' : 'w-fit'"
    role="group"
    aria-label="Chat setup"
    data-testid="composer-tabs"
  >
    <div
      v-if="project"
      class="composer-project-segment relative flex h-full min-w-0 shrink-0 items-center pl-3 pr-1.5"
      :class="hasSettings ? 'max-w-[45%]' : 'composer-project-segment-only max-w-full pr-3'"
    >
      <ComposerChip
        class="shrink!"
        data-testid="project-chip"
        :label="project.name"
        :title="`Project: ${project.name}`"
        :remove-label="`Remove project ${project.name} from this chat`"
        :removing="removing"
        @open="emit('open', 'project')"
        @remove="removeProject"
      >
        <template #icon>
          <ProjectIcon
            :project="project"
            class="h-3.5 w-3.5 shrink-0"
          />
        </template>
      </ComposerChip>
    </div>
    <span
      v-if="project && hasSettings"
      class="composer-project-divider mb-px h-[calc(100%-1px)] w-px shrink-0"
      aria-hidden="true"
      data-testid="composer-tabs-divider"
    />
    <div
      v-if="hasSettings"
      class="flex h-full min-w-0 flex-1 items-center pr-3"
      :class="project ? 'pl-1' : 'pl-3'"
    >
      <div
        v-if="chips.length"
        class="relative h-full min-w-0 flex-1 overflow-x-auto overflow-y-hidden [mask-image:linear-gradient(to_right,black_calc(100%-1rem),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        @wheel="scrollSideways"
      >
        <TransitionGroup
          tag="div"
          appear
          enter-active-class="transition duration-200 ease-out"
          enter-from-class="translate-y-1 opacity-0"
          enter-to-class="translate-y-0 opacity-100"
          leave-active-class="transition duration-150 ease-in"
          leave-from-class="translate-y-0 opacity-100"
          leave-to-class="translate-y-1 opacity-0"
          move-class="transition-transform duration-200"
          class="flex h-full w-max min-w-full flex-nowrap items-center gap-2 pr-4"
        >
          <ComposerChip
            v-for="chip in chips"
            :key="chip.id"
            :label="chip.label"
            :title="chip.title"
            :icon="chip.icon"
            :icon-url="chip.iconUrl"
            :remove-label="chip.removeLabel"
            @open="emit('open', chip.panel, chip.toolNamespace)"
            @remove="chip.remove()"
          />
        </TransitionGroup>
      </div>
      <button
        v-if="resettable.length"
        type="button"
        class="hit-area inline-flex shrink-0 items-center gap-1.5 rounded-sm px-1 text-ink-secondary transition-colors hover:text-theme-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
        :title="`Back to the defaults: ${resettable.join(', ')}`"
        data-testid="reset-all"
        @click="emit('reset')"
      >
        <Icon
          icon="lucide:rotate-ccw"
          class="h-3 w-3 shrink-0"
        />
        <!-- On phones the chips need the room. -->
        <span :class="{ 'max-sm:sr-only': chips.length }">{{ chips.length ? 'Reset all' : 'Reset to defaults' }}</span>
      </button>
    </div>
  </div>
  <p
    v-if="error"
    role="alert"
    class="mt-1 px-4 text-xs text-status-danger"
  >
    {{ error }}
  </p>
</template>

<style scoped>
/* Two stacked trapezoids: the outer one is the edge line, the inner one the
   fill. The fill reaches the top so the tab merges into the composer, covering
   its bottom border, and the edge shows only on the slanted sides and bottom. */
.composer-tabs {
  isolation: isolate;
  --composer-tabs-slant: 10px;
}

.composer-tabs::before,
.composer-tabs::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
}

.composer-tabs::before {
  background: var(--theme-composer-tab-line);
  clip-path: polygon(0 0, 100% 0, calc(100% - var(--composer-tabs-slant)) 100%, var(--composer-tabs-slant) 100%);
}

.composer-tabs::after {
  background: var(--theme-composer-tab-background);
  clip-path: polygon(
    1px 0,
    calc(100% - 1px) 0,
    calc(100% - var(--composer-tabs-slant) - 0.6px) calc(100% - 1px),
    calc(var(--composer-tabs-slant) + 0.6px) calc(100% - 1px)
  );
}

/* The project is a filled section of the same bevel, inset from its outline. */
.composer-project-segment {
  isolation: isolate;
}

.composer-project-segment::before {
  content: '';
  position: absolute;
  inset: 0 0 1px 1px;
  z-index: -1;
  background: color-mix(in srgb, var(--color-accent-500) 10%, var(--color-theme-700));
  clip-path: polygon(0 0, 100% 0, 100% 100%, calc(var(--composer-tabs-slant) - 0.4px) 100%);
}

.composer-project-segment-only::before {
  right: 1px;
  clip-path: polygon(0 0, 100% 0, calc(100% - var(--composer-tabs-slant) + 0.4px) 100%, calc(var(--composer-tabs-slant) - 0.4px) 100%);
}

.composer-project-divider {
  background: color-mix(in srgb, var(--color-accent-500) 25%, var(--color-theme-600));
}
</style>
