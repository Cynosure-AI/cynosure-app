<script setup lang="ts">
/** A glowing moon with a twinkling star: Dream is reviewing this chat in the background. */
withDefaults(defineProps<{
  /** corner: hangs over an avatar's corner. inline: sits in a row's status slot. */
  variant?: 'corner' | 'inline'
  label?: string
}>(), {
  variant: 'corner',
  label: 'Dreaming over this chat',
})
</script>

<template>
  <span
    class="dreaming-badge pointer-events-auto flex items-center justify-center text-hue-indigo"
    :class="variant === 'corner'
      ? 'dreaming-disc absolute -bottom-1 -right-1 h-3.5 w-3.5 rounded-full'
      : 'relative h-3.5 w-3.5 shrink-0'"
    role="img"
    :aria-label="label"
    :title="label"
  >
    <!-- Drawn here: an outline icon disappears at this size, and filled it looks like an eye. -->
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      :class="variant === 'corner' ? 'h-3 w-3' : 'h-3.5 w-3.5'"
    >
      <path
        class="dreaming-moon"
        d="M10.1 4.05A9 9 0 1 0 19.95 13.9A7 7 0 0 1 10.1 4.05Z"
      />
      <path
        class="dreaming-star"
        d="M17 2.5L18.3 6.7L22.5 8L18.3 9.3L17 13.5L15.7 9.3L11.5 8L15.7 6.7Z"
      />
    </svg>
  </span>
</template>

<style scoped>
.dreaming-badge {
  isolation: isolate;
}

/* The glow lies behind the disc and only changes opacity and size. */
.dreaming-badge::before {
  content: '';
  position: absolute;
  inset: -3px;
  z-index: -1;
  border-radius: 9999px;
  background: radial-gradient(circle, color-mix(in srgb, var(--color-hue-indigo) 65%, transparent) 35%, transparent 72%);
  pointer-events: none;
  animation: dreaming-glow 3.6s ease-in-out infinite;
}

.dreaming-disc::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--color-hue-indigo) 14%, var(--color-theme-950));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-hue-indigo) 55%, var(--color-theme-950));
}

/* Without a disc the glow sits right behind the moon, so it stays faint. */
.dreaming-badge:not(.dreaming-disc)::before {
  background: radial-gradient(circle, color-mix(in srgb, var(--color-hue-indigo) 28%, transparent) 20%, transparent 70%);
}

.dreaming-moon,
.dreaming-star {
  transform-box: fill-box;
  transform-origin: center;
}

.dreaming-moon {
  animation: dreaming-drift 3.6s ease-in-out infinite;
}

.dreaming-star {
  fill: color-mix(in srgb, var(--color-hue-indigo) 55%, var(--color-theme-100));
  animation: dreaming-twinkle 1.8s ease-in-out infinite;
}

@keyframes dreaming-drift {
  0%, 100% {
    transform: rotate(-8deg);
  }
  50% {
    transform: rotate(8deg);
  }
}

@keyframes dreaming-glow {
  0%, 100% {
    opacity: 0.35;
    transform: scale(0.9);
  }
  50% {
    opacity: 1;
    transform: scale(1.15);
  }
}

@keyframes dreaming-twinkle {
  0%, 100% {
    opacity: 0.35;
    transform: scale(0.65);
  }
  50% {
    opacity: 1;
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dreaming-badge::before,
  .dreaming-moon,
  .dreaming-star {
    animation: none;
  }
}
</style>
