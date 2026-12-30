<script setup lang="ts">
/**
 * Chooses a provider and model, for every kind of model: chat, media,
 * transcription, embedding and reranking. Rows show what a model costs and can
 * do; the list can be filtered by type and price, and sorted.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { LLMProviderConfig, ModelListItem, ModelListType } from "../../api/types";
import SelectField from "./SelectField.vue";
import ModelListFilters from "./model-picker/ModelListFilters.vue";
import ModelOptionDetails from "./model-picker/ModelOptionDetails.vue";
import ModelOptionRow from "./model-picker/ModelOptionRow.vue";
import type { SelectOption, SelectOptionGroup } from "./select";
import { useProviderStore } from "../../stores/provider.store";
import { api } from "../../api/client";
import { wsConnected } from "../../api/http";
import { useProviderLogos } from "../../composables/useProviderLogos";
import { SK_MODEL_SORT, SK_PROVIDER_MODEL_FAVORITES } from "../../utils/storage-keys";
import { pricingTooltipLines } from "../../utils/model-pricing";
import {
  compareModels,
  formatReleaseDate,
  isFreeToUse,
  modelPrice,
  modelTitle,
  runsLocally,
  type ModelRowData,
  type ModelSort,
} from "../../utils/model-summary";
import { shortModelLabel } from "../../utils/model-label";

interface ProviderModelSelection {
  providerId: string;
  model: string;
  modelType?: ModelListType;
  label: string;
  imgSrc?: string | null;
  iconName?: string;
  tooltip?: string;
  disabled?: boolean;
}

const props = withDefaults(
  defineProps<{
    providerId: string;
    modelValue: string;
    providers: Pick<
      LLMProviderConfig,
      "id" | "name" | "type" | "defaultModel" | "enabled"
    >[];
    modelType?: ModelListType;
    modelTypes?: ModelListType[];
    includeDefault?: boolean;
    defaultLabel?: string;
    defaultTag?: string;
    defaultIcon?: string;
    leadingSelections?: ProviderModelSelection[];
    /** Marked as recommended and listed first in its provider. */
    recommendedModel?: string;
    includeProviderDefault?: boolean;
    placeholder?: string;
    /** Looks like text instead of a field, for toolbars. */
    bare?: boolean;
    placement?: "below" | "above";
    align?: "start" | "center" | "end";
    disabled?: boolean;
    onlyShowAvailableModels?: boolean;
    /** Omit providers that finished loading without any models of the requested type. */
    hideEmptyProviders?: boolean;
    refreshKey?: string | number;
    /** What else the choice affects, shown above the list. */
    note?: string;
  }>(),
  {
    modelType: "llm",
    modelTypes: undefined,
    includeDefault: false,
    defaultLabel: "Use defaults",
    defaultTag: undefined,
    defaultIcon: "lucide:settings",
    leadingSelections: () => [],
    recommendedModel: undefined,
    includeProviderDefault: true,
    placeholder: "Select provider/model…",
    bare: false,
    placement: "below",
    align: "start",
    onlyShowAvailableModels: false,
    hideEmptyProviders: false,
    refreshKey: 0,
    note: undefined,
  },
);

const emit = defineEmits<{
  "update:providerId": [value: string];
  "update:modelValue": [value: string];
  change: [value: { providerId: string; model: string }];
  "open-change": [value: boolean];
}>();

const providerStore = useProviderStore();
const field = ref<{ show: () => void } | null>(null);
defineExpose({ show: () => field.value?.show() });
const { logoUrl } = useProviderLogos();

const sharedModelCache = new Map<string, {
  models: ModelListItem[];
  types: Record<string, ModelListType[]>;
  fetchedAt: number;
}>();
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;

const providerModels = ref<Record<string, ModelListItem[]>>({});
const providerModelTypes = ref<Record<string, Record<string, ModelListType[]>>>({});
const loadingByProvider = ref<Record<string, boolean>>({});
const favoriteModels = ref<ProviderModelSelection[]>(loadFavoriteModels());
const FAVORITES_CHANGED_EVENT = "cy-provider-model-favorites-changed";
let saveQueue: Promise<unknown> = Promise.resolve();
let pendingSave = false;

function cacheKey(providerId: string): string {
  return `${activeModelTypes.value.join("+")}:${providerId}`;
}

const activeModelTypes = computed(() =>
  props.modelTypes?.length ? props.modelTypes : [props.modelType],
);

/** Disabled providers are hidden, except one that is already selected so a saved choice stays visible. */
const selectableProviders = computed(() =>
  props.providers.filter((provider) => provider.enabled !== false || provider.id === props.providerId),
);

function encode(providerId: string, model: string): string {
  return JSON.stringify({ providerId, model });
}

function decode(value: string): { providerId: string; model: string } {
  try {
    const parsed = JSON.parse(value) as { providerId?: string; model?: string };
    return {
      providerId: parsed.providerId || "",
      model: parsed.model || "",
    };
  } catch {
    return { providerId: "", model: "" };
  }
}

function favoriteKey(
  providerId: string,
  model: string,
  modelType = props.modelType,
): string {
  return `${modelType}:${providerId}:${model}`;
}

function mergeModelItems(existing: ModelListItem, incoming: ModelListItem): ModelListItem {
  return {
    ...existing,
    ...incoming,
    name: incoming.name || existing.name,
    releasedAt: incoming.releasedAt ?? existing.releasedAt,
    contextLength: incoming.contextLength ?? existing.contextLength,
    inputModalities: incoming.inputModalities?.length ? incoming.inputModalities : existing.inputModalities,
    outputModalities: incoming.outputModalities?.length ? incoming.outputModalities : existing.outputModalities,
    supportsToolCalls: incoming.supportsToolCalls ?? existing.supportsToolCalls,
    pricing: incoming.pricing ?? existing.pricing,
  };
}

function loadFavoriteModels(): ProviderModelSelection[] {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(SK_PROVIDER_MODEL_FAVORITES) || "[]",
    ) as ProviderModelSelection[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((favorite) => favorite.providerId && favorite.model);
  } catch {
    return [];
  }
}

function persistFavoriteModels(): void {
  pendingSave = true;
  localStorage.setItem(
    SK_PROVIDER_MODEL_FAVORITES,
    JSON.stringify(favoriteModels.value),
  );
  window.dispatchEvent(new Event(FAVORITES_CHANGED_EVENT));
  const favorites = favoriteModels.value.map(({ providerId, model, modelType, label }) => ({
    providerId, model, modelType: modelType || "llm" as ModelListType, label,
  }));
  const snapshot = JSON.stringify(favoriteModels.value);
  saveQueue = saveQueue.catch(() => undefined)
    .then(() => api.modelFavorites.save(favorites))
    .then(() => {
      if (localStorage.getItem(SK_PROVIDER_MODEL_FAVORITES) === snapshot) pendingSave = false;
    });
  void saveQueue.catch(() => undefined);
}

async function restoreFavoriteModels(): Promise<void> {
  // A newly mounted selector must not read an older server value while a
  // favorite change from another selector is still being saved.
  await saveQueue.catch(() => undefined);
  if (pendingSave) {
    favoriteModels.value = loadFavoriteModels();
    persistFavoriteModels();
    await saveQueue.catch(() => undefined);
    if (pendingSave) return;
  }
  const before = localStorage.getItem(SK_PROVIDER_MODEL_FAVORITES);
  try {
    const saved = await api.modelFavorites.get();
    if (before !== localStorage.getItem(SK_PROVIDER_MODEL_FAVORITES)) return;
    if (!saved.initialized) {
      if (favoriteModels.value.length) persistFavoriteModels();
      return;
    }
    favoriteModels.value = saved.favorites;
    localStorage.setItem(SK_PROVIDER_MODEL_FAVORITES, JSON.stringify(saved.favorites));
    window.dispatchEvent(new Event(FAVORITES_CHANGED_EVENT));
  } catch {
    // Keep locally cached favorites while the app server is unavailable.
  }
}

function syncFavoriteModels(event?: Event): void {
  if (
    event instanceof StorageEvent &&
    event.key !== null &&
    event.key !== SK_PROVIDER_MODEL_FAVORITES
  ) {
    return;
  }
  favoriteModels.value = loadFavoriteModels();
}

onMounted(() => {
  window.addEventListener("storage", syncFavoriteModels);
  window.addEventListener(FAVORITES_CHANGED_EVENT, syncFavoriteModels);
  void restoreFavoriteModels();
});

watch(wsConnected, (connected) => {
  if (connected) void restoreFavoriteModels();
});

onBeforeUnmount(() => {
  window.removeEventListener("storage", syncFavoriteModels);
  window.removeEventListener(FAVORITES_CHANGED_EVENT, syncFavoriteModels);
});

function isFavorite(providerId: string, model: string, modelType = props.modelType): boolean {
  return favoriteModels.value.some(
    (favorite) =>
      favorite.providerId === providerId &&
      favorite.model === model &&
      (favorite.modelType || "llm") === modelType,
  );
}

function favoriteAction(
  providerId: string,
  model: string,
  modelType = props.modelType,
): Pick<
  SelectOption,
  "actionIconName" | "actionActive" | "actionLabel"
> {
  const active = isFavorite(providerId, model, modelType);
  return {
    actionIconName: "lucide:star",
    actionActive: active,
    actionLabel: active ? "Remove from favorites" : "Add to favorites",
  };
}

function optionModelType(providerId: string, model: string): ModelListType {
  const types = providerModelTypes.value[providerId]?.[model] || [];
  return types.includes(props.modelType) ? props.modelType : types[0] || props.modelType;
}

function toggleFavorite(option: SelectOption): void {
  const selection = decode(option.value);
  if (!selection.providerId || !selection.model) return;

  // Multiple selectors can be mounted at once. Always apply this change to the
  // latest persisted list so a stale selector cannot discard another one's
  // recently added (or removed) favorite.
  favoriteModels.value = loadFavoriteModels();
  const modelType = rowData(option)?.modelType || optionModelType(selection.providerId, selection.model);
  const key = favoriteKey(selection.providerId, selection.model, modelType);
  if (isFavorite(selection.providerId, selection.model, modelType)) {
    favoriteModels.value = favoriteModels.value.filter(
      (favorite) =>
        favoriteKey(favorite.providerId, favorite.model, favorite.modelType) !==
        key,
    );
  } else {
    const provider = props.providers.find((p) => p.id === selection.providerId);
    favoriteModels.value = [
      ...favoriteModels.value,
      {
        providerId: selection.providerId,
        model: selection.model,
        modelType,
        label: selection.model,
        imgSrc: provider ? logoUrl(provider.type) : null,
      },
    ];
  }

  persistFavoriteModels();
}

async function ensureProviderModels(providerId: string, refresh = false): Promise<void> {
  if (!providerId) return;
  const key = cacheKey(providerId);
  const cached = sharedModelCache.get(key);
  if (!refresh && cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) {
    providerModels.value = {
      ...providerModels.value,
      [providerId]: cached.models,
    };
    providerModelTypes.value = { ...providerModelTypes.value, [providerId]: cached.types };
    return;
  }
  if (cached) sharedModelCache.delete(key);
  if (loadingByProvider.value[providerId]) return;

  loadingByProvider.value = { ...loadingByProvider.value, [providerId]: true };
  try {
    const results = await Promise.all(
      activeModelTypes.value.map(async (type) => {
        try {
          return { type, models: await providerStore.listModelItems(providerId, type, refresh) };
        } catch {
          const models = await providerStore.listModels(providerId, type, refresh);
          return { type, models: models.map((id) => ({ id })) };
        }
      }),
    );
    const modelMap = new Map<string, ModelListItem>();
    const typeMap: Record<string, ModelListType[]> = {};
    for (const result of results) {
      for (const model of result.models) {
        const existing = modelMap.get(model.id);
        modelMap.set(model.id, existing ? mergeModelItems(existing, model) : model);
        const types = typeMap[model.id] || [];
        if (!types.includes(result.type)) typeMap[model.id] = [...types, result.type];
      }
    }
    const models = Array.from(modelMap.values()).sort((a, b) => a.id.localeCompare(b.id));
    const provider = props.providers.find((item) => item.id === providerId);
    const hasMetadata = models.some(modelHasMetadata);
    if (hasMetadata || provider?.type === 'ollama' || provider?.type === 'lmstudio' || provider?.type === 'unsloth') {
      sharedModelCache.set(key, { models, types: typeMap, fetchedAt: Date.now() });
    }
    providerModels.value = { ...providerModels.value, [providerId]: models };
    providerModelTypes.value = { ...providerModelTypes.value, [providerId]: typeMap };
  } catch {
    providerModels.value = { ...providerModels.value, [providerId]: [] };
  } finally {
    loadingByProvider.value = {
      ...loadingByProvider.value,
      [providerId]: false,
    };
  }
}

function modelHasMetadata(model: ModelListItem): boolean {
  return Boolean(
    model.name ||
    model.releasedAt ||
    model.contextLength ||
    model.inputModalities?.length ||
    model.outputModalities?.length ||
    typeof model.supportsToolCalls === 'boolean' ||
    model.pricing
  );
}

function refreshIncompleteModels(): void {
  for (const provider of selectableProviders.value) {
    const models = providerModels.value[provider.id] || [];
    const cached = sharedModelCache.get(cacheKey(provider.id));
    if (!models.length || !models.some(modelHasMetadata) ||
        (cached && Date.now() - cached.fetchedAt >= MODEL_CACHE_TTL_MS)) {
      sharedModelCache.delete(cacheKey(provider.id));
      void ensureProviderModels(provider.id);
    }
  }
}

watch(
  () => [selectableProviders.value.map((p) => p.id).join("|"), activeModelTypes.value.join("+")],
  () => {
    for (const provider of selectableProviders.value) {
      void ensureProviderModels(provider.id);
    }
  },
  { immediate: true },
);

watch(
  () => props.refreshKey,
  () => {
    const nextModels = { ...providerModels.value };
    for (const provider of selectableProviders.value) {
      sharedModelCache.delete(cacheKey(provider.id));
      delete nextModels[provider.id];
    }
    providerModels.value = nextModels;
    for (const provider of selectableProviders.value) {
      void ensureProviderModels(provider.id, true);
    }
  },
);

const selectedEncoded = computed(() =>
  encode(props.providerId || "", props.modelValue || ""),
);

/** Name and vendor of a model, also when only the id was saved and not where it is from. */
function titleOf(id: string, providerId?: string): { name: string; vendor: string } {
  const lists = providerId ? [providerModels.value[providerId] || []] : Object.values(providerModels.value);
  for (const models of lists) {
    const model = models.find((item) => item.id === id);
    if (model) return modelTitle(id, model.name);
  }
  return modelTitle(id);
}

const selectedTriggerLabel = computed(() => {
  // Leading selections (e.g. "Use agent model") may
  // carry sentinel values like "__agent_model__". Always show their friendly
  // label instead of the raw value, whether freshly selected or loaded from a
  // saved configuration.
  const leadingMatch = props.leadingSelections.find(
    (s) => s.providerId === (props.providerId || "") && s.model === (props.modelValue || ""),
  );
  if (leadingMatch) return leadingMatch.label;

  if (props.modelValue) return titleOf(props.modelValue, props.providerId).name;

  if (!props.providerId && props.includeDefault) {
    return titleOf(props.defaultLabel).name;
  }

  if (props.providerId && props.includeProviderDefault) {
    const provider = props.providers.find((item) => item.id === props.providerId);
    if (provider) {
      return provider.defaultModel ? titleOf(provider.defaultModel, provider.id).name : provider.name;
    }
  }

  return undefined;
});

const typeFilter = ref<ModelListType | "all">("all");
const freeOnly = ref(false);
const sort = ref<ModelSort>(loadSort());
const filtered = computed(() => typeFilter.value !== "all" || freeOnly.value);

function loadSort(): ModelSort {
  const saved = localStorage.getItem(SK_MODEL_SORT);
  return saved === "price" || saved === "context" || saved === "released" ? saved : "name";
}

watch(sort, (value) => localStorage.setItem(SK_MODEL_SORT, value));

function clearFilters(): void {
  typeFilter.value = "all";
  freeOnly.value = false;
}

function rowData(option: SelectOption | undefined): ModelRowData | undefined {
  return option?.data as ModelRowData | undefined;
}

/** Filters ask about models, so rows that are none, such as "Use chat provider", step aside. */
function matchesFilters(option: SelectOption): boolean {
  const data = rowData(option);
  if (!data?.id) return false;
  return (typeFilter.value === "all" || data.types.includes(typeFilter.value))
    && (!freeOnly.value || isFreeToUse(data.price));
}

/** Token prices share one unit, named in the group headings. Other lists name it in each row. */
const tokenPriceHint = computed(() => {
  if (typeFilter.value === "all" ? activeModelTypes.value.includes("llm") : typeFilter.value === "llm") return "In / out per 1M tokens";
  return props.modelType === "embedding" ? "Per 1M tokens" : undefined;
});

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

type PickerProvider = (typeof props.providers)[number];

/** What the rows of a model share, wherever they are listed. */
function modelRow(
  provider: PickerProvider,
  id: string,
  extra: Pick<ModelRowData, "note" | "badge"> & { modelType?: ModelListType } = {},
): Pick<SelectOption, "imgSrc" | "keywords" | "data"> {
  const model = (providerModels.value[provider.id] || []).find((item) => item.id === id);
  const price = modelPrice(model ?? { id }, {
    local: runsLocally(provider.type, id),
    sharedUnit: Boolean(tokenPriceHint.value),
    inputOnly: props.modelType === "embedding",
  });
  const types = providerModelTypes.value[provider.id]?.[id] || (extra.modelType ? [extra.modelType] : []);
  const released = sort.value === "released" ? formatReleaseDate(model?.releasedAt?.slice(0, 7)) : undefined;
  const data: ModelRowData = { id, types, model, price, released, ...extra };
  return {
    imgSrc: logoUrl(provider.type),
    keywords: [
      id,
      provider.name,
      isFreeToUse(price) ? "free" : "",
      model?.inputModalities?.includes("image") ? "vision" : "",
      ...(model ? pricingTooltipLines(model) : []),
    ].join(" "),
    data,
  };
}

const groups = computed((): SelectOptionGroup[] => {
  const topOptions: SelectOption[] = [];
  const providerById = new Map(
    selectableProviders.value.map((provider) => [provider.id, provider]),
  );
  const compare = compareModels(sort.value);
  const sorted = (options: SelectOption[]): SelectOption[] =>
    sort.value === "name" ? options : [...options].sort((a, b) => compare(rowData(a)!, rowData(b)!));

  if (props.includeDefault) {
    // The default can be a model id or a sentence such as "Use chat provider".
    const title = /^\S+$/.test(props.defaultLabel) ? titleOf(props.defaultLabel) : { name: props.defaultLabel, vendor: "" };
    topOptions.push({
      value: encode("", ""),
      label: title.name,
      iconName: props.defaultIcon,
      keywords: props.defaultLabel,
      data: { types: [], badge: props.defaultTag, note: title.vendor || undefined } satisfies ModelRowData,
    });
  }

  topOptions.push(
    ...props.leadingSelections.map((s) => ({
      value: encode(s.providerId, s.model),
      label: s.label,
      imgSrc: s.imgSrc,
      iconName: s.iconName,
      tooltip: s.tooltip,
      disabled: s.disabled,
    })),
  );

  const favorites: SelectOption[] = favoriteModels.value
    .filter(
      (favorite) =>
        providerById.has(favorite.providerId) &&
        activeModelTypes.value.includes(favorite.modelType || "llm") &&
        (!props.onlyShowAvailableModels ||
          (providerModels.value[favorite.providerId] || []).some((model) => model.id === favorite.model)),
    )
    .map((favorite) => {
      const provider = providerById.get(favorite.providerId)!;
      const modelType = favorite.modelType || "llm";
      const { name, vendor } = titleOf(favorite.model, favorite.providerId);
      return {
        value: encode(favorite.providerId, favorite.model),
        label: name,
        ...modelRow(provider, favorite.model, {
          modelType,
          // Favorites mix providers, so each row says which one it uses.
          note: vendor ? `${vendor} · ${provider.name}` : provider.name,
        }),
        ...favoriteAction(favorite.providerId, favorite.model, modelType),
      };
    });

  const visibleProviders = props.hideEmptyProviders
    ? selectableProviders.value.filter((provider) =>
      loadingByProvider.value[provider.id] ||
      (providerModels.value[provider.id] || []).length > 0 ||
      provider.id === props.providerId)
    : selectableProviders.value;

  const providerGroups: SelectOptionGroup[] = visibleProviders.map(
    (provider) => {
      const models = providerModels.value[provider.id] || [];
      const isLoading = !!loadingByProvider.value[provider.id];
      const options: SelectOption[] = [];

      if (props.includeProviderDefault) {
        options.push({
          value: encode(provider.id, ""),
          label: provider.defaultModel ? titleOf(provider.defaultModel, provider.id).name : `${provider.name} default`,
          ...(provider.defaultModel
            ? modelRow(provider, provider.defaultModel, { badge: "Default", note: `Set in ${provider.name}` })
            : { imgSrc: logoUrl(provider.type) }),
        });
      }

      // Saved and recommended models stay available when the provider does not list them.
      const unlisted = props.providerId === provider.id && !props.onlyShowAvailableModels
        ? [...new Set([props.recommendedModel, props.modelValue])]
          .filter((id): id is string => Boolean(id) && !models.some((model) => model.id === id))
        : [];
      for (const id of unlisted) {
        options.push({
          value: encode(provider.id, id),
          label: shortModelLabel(id),
          ...modelRow(provider, id, {
            modelType: props.modelType,
            badge: id === props.recommendedModel ? "Recommended" : "Current",
            note: isLoading ? undefined : "Not in the provider's list",
          }),
          ...favoriteAction(provider.id, id),
        });
      }

      if (isLoading && models.length === 0) {
        options.push({
          value: encode(provider.id, "__loading__"),
          label: "Loading models…",
          iconName: "lucide:loader-circle",
          iconClass: "animate-spin text-ink-muted",
          disabled: true,
        });
      } else if (!isLoading && models.length === 0) {
        options.push({
          value: encode(provider.id, "__none__"),
          label: "No models available",
          iconName: "lucide:circle-off",
          disabled: true,
        });
      } else {
        const titles = models.map((model) => modelTitle(model.id, model.name));
        const sameTitle = new Map<string, number>();
        for (const { name, vendor } of titles) sameTitle.set(`${vendor}:${name}`, (sameTitle.get(`${vendor}:${name}`) ?? 0) + 1);
        const rows = models.map((model, index) => {
          const { name, vendor } = titles[index];
          const ambiguous = sameTitle.get(`${vendor}:${name}`)! > 1;
          const modelType = optionModelType(provider.id, model.id);
          return {
            value: encode(provider.id, model.id),
            label: name,
            ...modelRow(provider, model.id, {
              modelType,
              badge: model.id === props.recommendedModel ? "Recommended" : undefined,
              // Models straight from their maker, and different ones with the same name, are told apart by id.
              note: (!ambiguous && vendor) || (name !== model.id ? model.id : undefined),
            }),
            ...favoriteAction(provider.id, model.id, modelType),
          };
        }).sort((a, b) => byName.compare(a.label, b.label));
        const recommended = rows.filter((row) => rowData(row)?.id === props.recommendedModel);
        options.push(...recommended, ...sorted(rows.filter((row) => !recommended.includes(row))));
      }

      return {
        label: provider.name,
        hint: models.length && !runsLocally(provider.type, "") ? tokenPriceHint.value : undefined,
        options,
      };
    },
  );

  return [
    ...(favorites.length ? [{ label: "Favorites", hint: tokenPriceHint.value, options: sorted(favorites) }] : []),
    ...(topOptions.length ? [{ options: topOptions }] : []),
    ...providerGroups,
  ];
});

const listedModels = computed(() =>
  groups.value.flatMap((group) => group.options.map(rowData)).filter((data) => data?.model));
/** In the order the picker was asked for. */
const listedTypes = computed(() =>
  activeModelTypes.value.filter((type) => listedModels.value.some((data) => data!.types.includes(type))));
const hasFree = computed(() => listedModels.value.some((data) =>
  isFreeToUse(data!.price) && (typeFilter.value === "all" || data!.types.includes(typeFilter.value))));
const hasDates = computed(() => listedModels.value.some((data) => data!.model!.releasedAt));
/** A long list keeps its height, so the filters stay under the pointer while they shorten it. */
const isLong = computed(() => listedModels.value.length > 6);

function onOpenChange(open: boolean): void {
  if (open) refreshIncompleteModels();
  // A forgotten filter would look like missing models the next time.
  else clearFilters();
  emit("open-change", open);
}

function onSelectionChange(value: string): void {
  const selection = decode(value);
  emit("update:providerId", selection.providerId);
  emit("update:modelValue", selection.model);
  emit("change", selection);
}
</script>

<template>
  <SelectField
    ref="field"
    :model-value="selectedEncoded"
    :groups="groups"
    :placeholder="placeholder"
    :selected-label="selectedTriggerLabel"
    :bare="bare"
    :placement="placement"
    :align="align"
    :disabled="disabled"
    :max-height="520"
    :row-height="46"
    :filter="filtered ? matchesFilters : undefined"
    :view-key="`${typeFilter} ${freeOnly} ${sort}`"
    :panel-class="['w-[32rem] max-w-[calc(100vw-1rem)]', isLong && 'h-[32.5rem]']"
    filterable
    virtualized
    @update:model-value="onSelectionChange"
    @option-action="toggleFavorite"
    @open-change="onOpenChange"
  >
    <template
      v-if="note || listedModels.length > 1"
      #toolbar
    >
      <p
        v-if="note"
        class="border-b border-theme-800 px-3 py-2 text-xs text-ink-muted"
      >
        {{ note }}
      </p>
      <ModelListFilters
        v-if="listedModels.length > 1"
        v-model:type="typeFilter"
        v-model:free-only="freeOnly"
        v-model:sort="sort"
        :types="listedTypes"
        :has-free="hasFree"
        :has-dates="hasDates"
      />
    </template>
    <template #option="{ option }">
      <ModelOptionRow
        :label="option.label"
        :data="rowData(option)"
      />
    </template>
    <template #empty>
      <div class="px-2.5 py-2 text-ink-muted">
        No models found.
        <button
          v-if="filtered"
          type="button"
          class="hit-area text-accent-fg hover:underline"
          @click="clearFilters"
        >
          Clear filters
        </button>
      </div>
    </template>
    <template #details="{ option }">
      <ModelOptionDetails
        :label="option?.label"
        :data="rowData(option)"
        :favorite="Boolean(option?.actionIconName)"
      />
    </template>
  </SelectField>
</template>
