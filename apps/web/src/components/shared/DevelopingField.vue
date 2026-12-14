<script setup lang="ts">
/**
 * A picture taking shape: soft blobs wander, merge and part as a halftone on the
 * dot lattice of WaterRippleField, and the drops they let fall ripple through
 * it. It stands in for media that is still being made. Reduced motion holds one
 * still frame, and a hidden page gets no frames from the browser.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { createRippleSurface, type RippleSurface } from './rippleSurface'
import { resolveThemeColor } from './themeColor'

const canvas = ref<HTMLCanvasElement | null>(null)

const CELL = 9
const MIN_DOT = 1.5
const MAX_DOT = 6
const STEP_MS = 1000 / 60
const MAX_FRAME_MS = STEP_MS * 3
const DROP_INTERVAL_MS = 1450
const DROP_STRENGTH = 0.4
// How much a wave crest swells the dots it passes, and how far its slope shifts them.
const WAVE_SWELL = 0.9
const REFRACTION = 5

/** Wandering paths in shares of the field; the odd speeds keep the pattern from repeating. */
const BLOBS = [
  { x: 0.31, y: 0.4, reach: 0.22, size: 0.24, speed: 0.00026, phase: 0 },
  { x: 0.67, y: 0.57, reach: 0.2, size: 0.21, speed: 0.00033, phase: 2.1 },
  { x: 0.5, y: 0.34, reach: 0.31, size: 0.16, speed: 0.00042, phase: 4.4 },
  { x: 0.46, y: 0.7, reach: 0.28, size: 0.14, speed: 0.0005, phase: 1.3 },
]

let ctx: CanvasRenderingContext2D | null = null
let surface: RippleSurface | null = null
let previousWater = new Float32Array(0)
let water = new Float32Array(0)
let width = 0
let height = 0
let baseColor = ''
let frame = 0
let lastFrame: number | undefined
let elapsed = 0
let backlog = 0
let nextDrop = DROP_INTERVAL_MS / 2
let observer: ResizeObserver | null = null
// Several tiles side by side should not move in step.
const offset = Math.random() * 100_000

function blobsAt(now: number) {
  const t = now + offset
  // Between the short and the long side, so wide and tall frames fill up too.
  const scale = Math.sqrt(width * height)
  return BLOBS.map(({ x, y, reach, size, speed, phase }) => ({
    x: width * (x + reach * Math.sin(t * speed + phase)),
    y: height * (y + reach * Math.cos(t * speed * 0.83 + phase * 1.7)),
    radiusSq: (scale * size * (1 + 0.12 * Math.sin(t * speed * 2.3 + phase))) ** 2,
  }))
}

function draw(): void {
  if (!ctx || !surface) return
  const { cols, rows, height: currentWater } = surface
  // Blend fixed simulation steps so the waves move smoothly at any refresh rate.
  const blend = backlog / STEP_MS
  for (let i = 0; i < water.length; i++) {
    water[i] = previousWater[i]! + (currentWater[i]! - previousWater[i]!) * blend
  }
  const blobs = blobsAt(elapsed)
  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = baseColor
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      const x = (c + 0.5) * CELL
      const y = (r + 0.5) * CELL
      // Metaballs: the fields add up, so blobs that come close flow together.
      let field = 0
      for (const blob of blobs) {
        const distance = (x - blob.x) ** 2 + (y - blob.y) ** 2
        field += blob.radiusSq / (distance + blob.radiusSq * 0.35)
      }
      const body = Math.min(1, Math.max(0, (field - 0.3) / 3.2))
      const ripple = -water[i]! * WAVE_SWELL * (0.25 + body)
      const level = Math.min(1, Math.max(0, body * body * (3 - 2 * body) + ripple))
      const size = MIN_DOT + (MAX_DOT - MIN_DOT) * level
      const slopeX = c > 0 && c < cols - 1 ? water[i + 1]! - water[i - 1]! : 0
      const slopeY = r > 0 && r < rows - 1 ? water[i + cols]! - water[i - cols]! : 0
      ctx.globalAlpha = 0.16 + 0.7 * level
      ctx.fillRect(x + slopeX * REFRACTION - size / 2, y + slopeY * REFRACTION - size / 2, size, size)
    }
  }
  ctx.globalAlpha = 1
}

function tick(now: number): void {
  frame = requestAnimationFrame(tick)
  const delta = Math.min(now - (lastFrame ?? now), MAX_FRAME_MS)
  lastFrame = now
  if (!surface) return
  elapsed += delta
  backlog += delta
  while (backlog >= STEP_MS) {
    const stepTime = elapsed - backlog + STEP_MS
    if (stepTime >= nextDrop) {
      const blobs = blobsAt(stepTime)
      const source = blobs[Math.floor(Math.random() * blobs.length)]!
      surface.drop(source.x / CELL - 0.5, source.y / CELL - 0.5, DROP_STRENGTH)
      nextDrop += DROP_INTERVAL_MS
    }
    previousWater.set(surface.height)
    surface.step()
    backlog -= STEP_MS
  }
  draw()
}

function resize(): void {
  const el = canvas.value
  if (!el || !ctx) return
  const rect = el.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  width = rect.width
  height = rect.height
  el.width = Math.round(width * dpr)
  el.height = Math.round(height * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  surface = createRippleSurface(Math.ceil(width / CELL), Math.ceil(height / CELL))
  previousWater = new Float32Array(surface.height.length)
  water = new Float32Array(surface.height.length)
  baseColor = resolveThemeColor(el, '--color-accent-500')
  draw()
}

onMounted(() => {
  const el = canvas.value
  ctx = el?.getContext('2d') ?? null
  if (!el || !ctx) return
  resize()
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(resize)
    observer.observe(el)
  }
  if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) frame = requestAnimationFrame(tick)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  observer?.disconnect()
})
</script>

<template>
  <canvas
    ref="canvas"
    class="block h-full w-full"
    aria-hidden="true"
  />
</template>
