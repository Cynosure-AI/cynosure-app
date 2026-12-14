<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { Icon } from "@iconify/vue";
import { Marked } from "marked";
import TurndownService from "turndown";
import { EditorContent, useEditor } from "@tiptap/vue-3";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import { Table } from "@tiptap/extension-table";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableRow } from "@tiptap/extension-table-row";
import { api } from "../../api/client";
import type { MemoryDiffSegment, MemoryDocumentChunks, MemoryRevisionSummary } from "../../api/types";
import TextField from "../shared/TextField.vue";
import BaseButton from "../shared/BaseButton.vue";
import IconButton from "../shared/IconButton.vue";
import PopoverPanel from "../shared/PopoverPanel.vue";
import SaveBar from "../shared/SaveBar.vue";
import MemoryInlineDiff from "./MemoryInlineDiff.vue";
import MemoryChunkMarkers from "./MemoryChunkMarkers.vue";
import { askConfirm } from "../../composables/useConfirm";
import { useUnsavedChanges } from "../../composables/useUnsavedChanges";

const props = defineProps<{
  folderId: string;
  sourceFile: string;
}>();

const emit = defineEmits<{
  close: [];
  saved: [payload: { fileName: string; chunksStored: number }];
}>();

const markdownParser = new Marked({ breaks: true });
const headingLevels = [1, 2, 3] as const;

type HeadingLevel = (typeof headingLevels)[number];

const turndown = new TurndownService({
  codeBlockStyle: "fenced",
  emDelimiter: "*",
  headingStyle: "atx",
});

turndown.addRule("strikethrough", {
  filter: ["s", "del"],
  replacement: (content) => `~~${content}~~`,
});

function tableCellMarkdown(cell: Element): string {
  const text = turndown.turndown(cell.innerHTML).replace(/\n+/g, " ").replace(/\|/g, "\\|").trim();
  return ` ${text} `;
}

turndown.addRule("table", {
  filter: "table",
  replacement: (_content, node) => {
    const table = node as HTMLTableElement;
    const rows = Array.from(table.querySelectorAll("tr"));
    if (!rows.length) return "";

    const markdownRows = rows.map(row =>
      `|${Array.from(row.children).map(tableCellMarkdown).join("|")}|`
    );
    const columnCount = rows[0]?.children.length || 1;
    const separator = `|${Array.from({ length: columnCount }, () => " --- ").join("|")}|`;

    return `\n\n${[markdownRows[0], separator, ...markdownRows.slice(1)].join("\n")}\n\n`;
  },
});

const loading = ref(false);
const saving = ref(false);
const error = ref("");
const saveError = ref("");
const loadedRevision = ref("");
const editableTitle = ref("");
const currentFileName = ref("");
const documentRef = ref("");
const showHistory = ref(false);
const revisions = ref<MemoryRevisionSummary[]>([]);
const selectedRevisionId = ref("");
const revisionDiff = ref<MemoryDiffSegment[]>([]);
const historyLoading = ref(false);
const editorDirty = ref(false);
const chunks = ref<MemoryDocumentChunks["chunks"]>([]);
let contentLoadSequence = 0;
let historyLoadSequence = 0;
let chunksLoadSequence = 0;

const editor = useEditor({
  extensions: [
    StarterKit.configure({
      link: false,
    }),
    // Text typed after a link is not part of it.
    Link.extend({ inclusive: false }).configure({
      autolink: true,
      openOnClick: false,
      HTMLAttributes: {
        rel: "noopener noreferrer",
        target: "_blank",
      },
    }),
    Table.configure({
      resizable: true,
    }),
    TableRow,
    TableHeader,
    TableCell,
  ],
  content: "",
  editorProps: {
    attributes: {
      class: "memory-editor-content",
    },
  },
  onUpdate: () => {
    editorDirty.value = true;
  },
});

const hasChanges = computed(() => editorDirty.value);

const hasNameChange = computed(() => titleToFileName(editableTitle.value) !== currentFileName.value);
const isDirty = computed(() => !loading.value && (hasChanges.value || hasNameChange.value));
const canSave = computed(() => Boolean(titleToFileName(editableTitle.value)) && isDirty.value);

const { confirmLeave } = useUnsavedChanges({
  dirty: () => isDirty.value,
  saving: () => saving.value,
  message: "This document has changes that have not been saved.",
  discard: () => {
    editorDirty.value = false;
    editableTitle.value = splitFileName(currentFileName.value).stem;
  },
  // The folder and the view are part of the address, and changing them closes the document.
  staysOpen: () => false,
});
defineExpose({ confirmLeave });

function splitFileName(fileName: string): { stem: string; ext: string } {
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0) return { stem: fileName, ext: ".md" };
  return {
    stem: fileName.slice(0, dotIndex),
    ext: fileName.slice(dotIndex),
  };
}

function titleToFileName(title: string): string {
  const { ext } = splitFileName(currentFileName.value || props.sourceFile);
  let stem = title.trim();
  for (const knownExt of [".md", ".markdown", ".txt"]) {
    if (stem.toLowerCase().endsWith(knownExt)) {
      stem = stem.slice(0, -knownExt.length).trim();
      break;
    }
  }
  return stem ? `${stem}${ext}` : "";
}

function markdownToHtml(markdown: string): string {
  return markdownParser.parse(markdown) as string;
}

function editorToMarkdown(): string {
  const html = editor.value?.getHTML() || "";
  return `${turndown.turndown(html).trim()}\n`;
}

async function loadContent() {
  if (!props.folderId || !props.sourceFile || !editor.value) return;
  const sequence = ++contentLoadSequence;
  ++historyLoadSequence;
  loading.value = true;
  error.value = "";
  saveError.value = "";
  showHistory.value = false;
  revisions.value = [];
  selectedRevisionId.value = "";
  revisionDiff.value = [];
  historyLoading.value = false;
  editorDirty.value = false;
  currentFileName.value = props.sourceFile;
  editableTitle.value = splitFileName(props.sourceFile).stem;
  try {
    const res = await api.memoryFolders.getFileContent(props.folderId, props.sourceFile);
    if (sequence !== contentLoadSequence) return;
    loadedRevision.value = res.revision;
    documentRef.value = res.documentRef || "";
    await nextTick();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (sequence !== contentLoadSequence) return;
    editor.value.commands.setContent(markdownToHtml(res.content), { emitUpdate: false });
    editorDirty.value = false;
  } catch (err) {
    if (sequence !== contentLoadSequence) return;
    error.value = (err as Error).message || "Failed to load memory";
    editor.value.commands.clearContent(false);
  } finally {
    if (sequence === contentLoadSequence) loading.value = false;
  }
}

/** Chunk boundaries of the indexed revision; unindexed documents show none. */
async function loadChunks() {
  if (!props.folderId || !props.sourceFile) return;
  const sequence = ++chunksLoadSequence;
  chunks.value = [];
  try {
    const result = await api.memoryFolders.getDocumentChunks(props.folderId, props.sourceFile);
    if (sequence === chunksLoadSequence) chunks.value = result.chunks;
  } catch {
    // Markers are a reading aid; the document stays editable without them.
  }
}

async function loadHistory() {
  const sequence = ++historyLoadSequence;
  historyLoading.value = true;
  try {
    // A new document has no reference until it is indexed, some time after the first save.
    if (!documentRef.value) {
      const res = await api.memoryFolders.getFileContent(props.folderId, currentFileName.value);
      if (sequence !== historyLoadSequence) return;
      documentRef.value = res.documentRef || "";
      if (!documentRef.value) return;
    }
    const targetDocumentRef = documentRef.value;
    const nextRevisions = await api.memoryFolders.listRevisions(targetDocumentRef);
    if (sequence !== historyLoadSequence || targetDocumentRef !== documentRef.value) return;
    revisions.value = nextRevisions;
    if (revisions.value.length) await selectRevision(revisions.value[0].id);
  } catch (err) {
    if (sequence !== historyLoadSequence) return;
    error.value = (err as Error).message || "Failed to load revision history";
  } finally {
    if (sequence === historyLoadSequence) historyLoading.value = false;
  }
}

async function selectRevision(id: string) {
  const sequence = historyLoadSequence;
  const targetDocumentRef = documentRef.value;
  selectedRevisionId.value = id;
  const index = revisions.value.findIndex(item => item.id === id);
  const selected = revisions.value[index];
  const previous = revisions.value[index + 1];
  if (!selected) return;
  if (!previous) {
    const revision = await api.memoryFolders.getRevision(documentRef.value, id);
    if (sequence !== historyLoadSequence || targetDocumentRef !== documentRef.value) return;
    revisionDiff.value = revision.content ? [{ type: "added", text: revision.content }] : [];
    return;
  }
  const diff = await api.memoryFolders.getRevisionDiff(targetDocumentRef, previous.id, selected.id);
  if (sequence !== historyLoadSequence || targetDocumentRef !== documentRef.value) return;
  revisionDiff.value = diff.segments;
}

async function toggleHistory() {
  if (showHistory.value) {
    showHistory.value = false;
    ++historyLoadSequence;
    historyLoading.value = false;
    return;
  }
  showHistory.value = true;
  await loadHistory();
}

async function restoreSelectedRevision() {
  const revisionId = selectedRevisionId.value;
  if (!revisionId) return;
  const restored = await askConfirm({
    title: "Restore this revision?",
    message: hasChanges.value
      ? "It becomes the current version of the document. Your unsaved changes are lost."
      : "It becomes the current version of the document.",
    confirmLabel: "Restore",
    tone: hasChanges.value ? "danger" : "default",
    icon: "lucide:history",
    action: () => api.memoryFolders.restoreRevision(documentRef.value, revisionId, loadedRevision.value),
  });
  if (!restored) return;
  showHistory.value = false;
  await loadContent();
  emit("saved", { fileName: currentFileName.value, chunksStored: 0 });
}

async function applyRename() {
  const nextFileName = titleToFileName(editableTitle.value);
  if (!nextFileName || nextFileName === currentFileName.value) return currentFileName.value;
  const res = await api.memoryFolders.renameFile(props.folderId, currentFileName.value, nextFileName);
  currentFileName.value = res.fileName;
  editableTitle.value = splitFileName(res.fileName).stem;
  return res.fileName;
}

async function saveContent() {
  if (!editor.value || saving.value || !canSave.value) return;
  saving.value = true;
  saveError.value = "";
  try {
    const markdown = editorToMarkdown();
    const chunksStored = 0;
    const fileName = await applyRename();
    if (hasChanges.value) {
      const res = await api.memoryFolders.updateFileContent(
        props.folderId,
        fileName,
        markdown,
        loadedRevision.value,
      );
      loadedRevision.value = res.revision;
      currentFileName.value = res.fileName;
      editorDirty.value = false;
    }
    editableTitle.value = splitFileName(fileName).stem;
    emit("saved", { fileName, chunksStored });
  } catch (err) {
    saveError.value = `Changes were not saved: ${(err as Error).message}`;
  } finally {
    saving.value = false;
  }
}

const linkAnchor = ref<HTMLElement | null>(null);
const linkUrl = ref("");

function openLink(event: MouseEvent) {
  linkUrl.value = editor.value?.getAttributes("link").href || "";
  linkAnchor.value = event.currentTarget as HTMLElement;
}

/** An empty address removes the link. Without selected text the address itself becomes the text. */
function applyLink() {
  linkAnchor.value = null;
  const href = linkUrl.value.trim();
  const chain = editor.value?.chain().focus().extendMarkRange("link");
  if (!chain) return;
  if (!href) chain.unsetLink().run();
  else if (editor.value?.state.selection.empty && !editor.value.isActive("link")) {
    chain.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
  } else chain.setLink({ href }).run();
}

function toggleHeading(level: HeadingLevel) {
  editor.value?.chain().focus().toggleHeading({ level }).run();
}

async function close() {
  if (await confirmLeave()) emit("close");
}

watch(
  () => [props.folderId, props.sourceFile, editor.value] as const,
  () => {
    void loadContent().then(() => loadChunks());
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  ++contentLoadSequence;
  ++historyLoadSequence;
  ++chunksLoadSequence;
  editor.value?.destroy();
});
</script>

<template>
  <section
    aria-label="Memory document editor"
    class="flex h-[calc(100dvh-16rem)] min-h-[28rem] min-w-0 flex-col overflow-hidden rounded-xl border border-theme-800"
  >
    <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div class="flex items-center gap-3 px-5 py-3 border-b border-theme-800 bg-theme-950/25 shrink-0">
        <IconButton
          icon="lucide:arrow-left"
          label="Back to files"
          :disabled="saving"
          @click="close"
        />
        <label class="text-xs text-ink-muted shrink-0">Name</label>
        <TextField
          v-model="editableTitle"
          aria-label="Document name"
          :disabled="loading || saving"
          class="flex-1"
          @keydown.enter.prevent="saveContent"
        />
      </div>

      <div class="flex items-center gap-1 px-4 py-2 border-b border-theme-800 bg-theme-950/35 shrink-0 overflow-x-auto">
        <button
          class="mr-2 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs text-ink-secondary transition hover:bg-theme-800 hover:text-theme-100"
          :class="{ 'bg-accent-500/15 text-accent-fg': showHistory }"
          :disabled="loading"
          title="Revision history"
          @click="toggleHistory"
        >
          <Icon
            icon="lucide:history"
            class="h-4 w-4"
          />
          History
        </button>
        <button
          v-for="button in [
            { icon: 'lucide:bold', title: 'Bold', action: () => editor?.chain().focus().toggleBold().run(), active: editor?.isActive('bold') },
            { icon: 'lucide:italic', title: 'Italic', action: () => editor?.chain().focus().toggleItalic().run(), active: editor?.isActive('italic') },
            { icon: 'lucide:strikethrough', title: 'Strike', action: () => editor?.chain().focus().toggleStrike().run(), active: editor?.isActive('strike') },
            { icon: 'lucide:code', title: 'Inline code', action: () => editor?.chain().focus().toggleCode().run(), active: editor?.isActive('code') },
          ]"
          :key="button.title"
          :title="button.title"
          :class="button.active ? 'bg-accent-500/15 text-accent-fg' : 'text-ink-secondary hover:text-theme-100 hover:bg-theme-800/70'"
          class="p-2 rounded-lg transition-colors shrink-0 disabled:opacity-40"
          :disabled="!editor || loading"
          @click="button.action"
        >
          <Icon
            :icon="button.icon"
            class="w-4 h-4"
          />
        </button>

        <div class="mx-1 h-5 w-px bg-theme-800 shrink-0" />

        <button
          v-for="level in headingLevels"
          :key="level"
          :title="`Heading ${level}`"
          :class="editor?.isActive('heading', { level }) ? 'bg-accent-500/15 text-accent-fg' : 'text-ink-secondary hover:text-theme-100 hover:bg-theme-800/70'"
          class="px-2.5 py-2 rounded-lg transition-colors text-xs font-semibold shrink-0 disabled:opacity-40"
          :disabled="!editor || loading"
          @click="toggleHeading(level)"
        >
          H{{ level }}
        </button>

        <div class="mx-1 h-5 w-px bg-theme-800 shrink-0" />

        <button
          v-for="button in [
            { icon: 'lucide:list', title: 'Bullet list', action: () => editor?.chain().focus().toggleBulletList().run(), active: editor?.isActive('bulletList') },
            { icon: 'lucide:list-ordered', title: 'Numbered list', action: () => editor?.chain().focus().toggleOrderedList().run(), active: editor?.isActive('orderedList') },
            { icon: 'lucide:quote', title: 'Quote', action: () => editor?.chain().focus().toggleBlockquote().run(), active: editor?.isActive('blockquote') },
            { icon: 'lucide:square-code', title: 'Code block', action: () => editor?.chain().focus().toggleCodeBlock().run(), active: editor?.isActive('codeBlock') },
            { icon: 'lucide:link', title: 'Link', action: openLink, active: editor?.isActive('link') },
          ]"
          :key="button.title"
          :title="button.title"
          :class="button.active ? 'bg-accent-500/15 text-accent-fg' : 'text-ink-secondary hover:text-theme-100 hover:bg-theme-800/70'"
          class="p-2 rounded-lg transition-colors shrink-0 disabled:opacity-40"
          :disabled="!editor || loading"
          @click="button.action"
        >
          <Icon
            :icon="button.icon"
            class="w-4 h-4"
          />
        </button>
      </div>

      <PopoverPanel
        :open="Boolean(linkAnchor)"
        :anchor="linkAnchor"
        label="Link"
        :initial-focus="panel => panel.querySelector('input')"
        class="w-80 max-w-[calc(100vw-1rem)] p-3"
        @close="linkAnchor = null"
      >
        <form
          class="flex items-center gap-2"
          @submit.prevent="applyLink"
        >
          <TextField
            v-model="linkUrl"
            placeholder="https://…"
            aria-label="Link address"
            autocomplete="off"
            class="flex-1"
          />
          <BaseButton
            type="submit"
            variant="primary"
          >
            {{ linkUrl.trim() || !editor?.isActive('link') ? 'Apply' : 'Remove' }}
          </BaseButton>
        </form>
      </PopoverPanel>

      <div
        v-if="error"
        class="px-5 py-2 bg-status-danger/10 border-b border-status-danger/20 text-xs text-status-danger shrink-0"
      >
        {{ error }}
      </div>

      <div
        v-if="showHistory"
        class="grid min-h-0 flex-1 grid-cols-[220px_1fr] bg-theme-950/45"
      >
        <div class="overflow-y-auto border-r border-theme-800 p-2">
          <div
            v-if="historyLoading"
            class="p-3 text-xs text-ink-muted"
          >
            Loading history…
          </div>
          <div
            v-else-if="!revisions.length"
            class="p-3 text-xs text-ink-muted"
          >
            No revisions yet. The first one appears once the document is indexed.
          </div>
          <button
            v-for="revision in revisions"
            :key="revision.id"
            class="mb-1 block w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-theme-800"
            :class="selectedRevisionId === revision.id ? 'bg-accent-500/15 text-accent-fg' : 'text-ink-secondary'"
            @click="selectRevision(revision.id)"
          >
            <span class="block font-medium">Revision {{ revision.revisionNumber }}</span>
            <span class="block text-[10px] opacity-75">{{ revision.source }} · {{ new Date(revision.createdAt).toLocaleString() }}</span>
          </button>
        </div>
        <MemoryInlineDiff
          :segments="revisionDiff"
          class="m-3"
        />
      </div>
      <div
        v-else
        class="relative flex min-h-0 flex-1 bg-theme-950/45"
      >
        <div
          v-if="loading"
          class="absolute inset-0 z-cover flex items-center justify-center gap-2 bg-theme-950/65 text-ink-muted text-sm"
        >
          <Icon
            icon="lucide:loader-2"
            class="w-4 h-4 animate-spin"
          />
          Loading…
        </div>
        <div class="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <div class="relative min-h-full">
            <EditorContent
              :editor="editor"
              class="memory-editor-shell"
            />
            <MemoryChunkMarkers
              v-if="chunks.length"
              :editor="editor"
              :chunks="chunks"
            />
          </div>
        </div>
      </div>
    </div>

    <div
      v-if="showHistory && selectedRevisionId"
      class="flex shrink-0 justify-end gap-2 border-t border-theme-800 bg-theme-950/25 px-5 py-3"
    >
      <BaseButton
        variant="secondary"
        :disabled="saving"
        @click="restoreSelectedRevision"
      >
        Restore revision
      </BaseButton>
    </div>
    <SaveBar
      docked
      :dirty="isDirty"
      :saving="saving"
      :error="saveError"
      :problem="titleToFileName(editableTitle) ? '' : 'Enter a name.'"
      @save="saveContent"
      @discard="loadContent"
      @dismiss-error="saveError = ''"
    />
  </section>
</template>

<style scoped>
.memory-editor-shell {
  display: flex;
  min-height: 100%;
}

:deep(.memory-editor-content) {
  flex: 1;
  min-width: 0;
  padding: 1.25rem;
  /* Reserve a right gutter so chunk markers never overlap the text. */
  padding-right: 7rem;
  color: var(--color-theme-200);
  outline: none;
  line-height: 1.65;
}

:deep(.memory-editor-content > *:first-child) {
  margin-top: 0;
}

:deep(.memory-editor-content p) {
  margin: 0.55rem 0;
}

:deep(.memory-editor-content h1),
:deep(.memory-editor-content h2),
:deep(.memory-editor-content h3) {
  color: var(--color-theme-100);
  font-weight: 700;
  letter-spacing: 0;
  margin: 1rem 0 0.5rem;
}

:deep(.memory-editor-content h1) {
  font-size: 1.5rem;
  line-height: 2rem;
}

:deep(.memory-editor-content h2) {
  font-size: 1.25rem;
  line-height: 1.75rem;
}

:deep(.memory-editor-content h3) {
  font-size: 1.125rem;
  line-height: 1.65rem;
}

:deep(.memory-editor-content ul),
:deep(.memory-editor-content ol) {
  margin: 0.5rem 0 0.5rem 1.25rem;
  padding-left: 1rem;
}

:deep(.memory-editor-content ul) {
  list-style-type: disc;
}

:deep(.memory-editor-content ol) {
  list-style-type: decimal;
}

:deep(.memory-editor-content blockquote) {
  margin: 0.65rem 0;
  padding: 0.4rem 0.75rem;
  border-left: 3px solid var(--color-theme-600);
  background: rgba(39, 39, 42, 0.35);
  color: var(--color-theme-300);
}

:deep(.memory-editor-content pre) {
  margin: 0.75rem 0;
  padding: 0.85rem;
  border-radius: 0.5rem;
  background: var(--color-theme-950);
  border: 1px solid var(--color-theme-800);
  overflow-x: auto;
}

:deep(.memory-editor-content code) {
  color: var(--color-accent-300);
}

:deep(.memory-editor-content :not(pre) > code) {
  padding: 0.1rem 0.3rem;
  border-radius: 0.25rem;
  background: var(--color-theme-800);
}

:deep(.memory-editor-content a) {
  color: var(--color-accent-300);
  text-decoration: underline;
  text-underline-offset: 2px;
}

:deep(.memory-editor-content table) {
  width: 100%;
  border-collapse: collapse;
  margin: 0.75rem 0;
  font-size: 0.85rem;
  border: 1px solid var(--color-theme-700);
  border-radius: 0.5rem;
  overflow: hidden;
}

:deep(.memory-editor-content thead) {
  background: var(--color-theme-700);
}

:deep(.memory-editor-content th) {
  padding: 0.5rem 0.75rem;
  text-align: left;
  font-weight: 600;
  color: var(--color-theme-100);
  border-bottom: 2px solid var(--color-theme-600);
  border-right: 1px solid var(--color-theme-600);
  white-space: nowrap;
}

:deep(.memory-editor-content th:last-child) {
  border-right: none;
}

:deep(.memory-editor-content td) {
  padding: 0.4rem 0.75rem;
  border-bottom: 1px solid var(--color-theme-700);
  border-right: 1px solid var(--color-theme-700);
  color: var(--color-theme-300);
  vertical-align: top;
}

:deep(.memory-editor-content td:last-child) {
  border-right: none;
}

:deep(.memory-editor-content tr:last-child td) {
  border-bottom: none;
}

:deep(.memory-editor-content tbody tr:nth-child(even)) {
  background: var(--color-theme-800);
}

:deep(.memory-editor-content tbody tr:nth-child(odd)) {
  background: color-mix(in srgb, var(--color-theme-800) 40%, var(--color-theme-900));
}

:deep(.memory-editor-content .column-resize-handle) {
  bottom: -2px;
  pointer-events: none;
  position: absolute;
  right: -2px;
  top: 0;
  width: 4px;
  background-color: var(--color-accent-500);
}
</style>
