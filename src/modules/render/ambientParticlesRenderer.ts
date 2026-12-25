import type { Canvas2DContext } from './hitLineRenderer'
import type { AmbientParticleKind } from '../theme/themeTypes'

interface AmbientParticle {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  phase: number
  rot: number
  vRot: number
  alpha: number
  colorIdx: number
}

const MAX_AMBIENT_PARTICLES = 28

const PALETTES: Record<Exclude<AmbientParticleKind, 'none'>, readonly string[]> = {
  snow: ['#ffffff', '#e0f2fe', '#bae6fd'],
  petals: ['#fce7f3', '#f9a8d4', '#f472b6'],
  fireflies: ['#ecfeff', '#67e8f9', '#fef08a'],
  leaves: ['#fb923c', '#f59e0b', '#dc2626'],
  stars: ['#ffffff', '#e0e7ff', '#bae6fd'],
}

function createParticle(kind: Exclude<AmbientParticleKind, 'none'>, width: number, height: number, randomY: boolean): AmbientParticle {
  const x = Math.random() * Math.max(1, width)
  const y = randomY ? Math.random() * Math.max(1, height) : -16 - Math.random() * 40
  const colorIdx = Math.floor(Math.random() * PALETTES[kind].length)

  switch (kind) {
    case 'snow':
      return { x, y, vx: (Math.random() - 0.5) * 14, vy: 22 + Math.random() * 28, size: 1.8 + Math.random() * 3.2, phase: Math.random() * Math.PI * 2, rot: 0, vRot: 0, alpha: 0.35 + Math.random() * 0.5, colorIdx }
    case 'petals':
      return { x, y, vx: 12 + Math.random() * 22, vy: 24 + Math.random() * 24, size: 4 + Math.random() * 4.5, phase: Math.random() * Math.PI * 2, rot: Math.random() * Math.PI * 2, vRot: (Math.random() - 0.5) * 2.2, alpha: 0.45 + Math.random() * 0.4, colorIdx }
    case 'leaves':
      return { x, y, vx: (Math.random() - 0.35) * 26, vy: 28 + Math.random() * 28, size: 5 + Math.random() * 5, phase: Math.random() * Math.PI * 2, rot: Math.random() * Math.PI * 2, vRot: (Math.random() - 0.5) * 2.6, alpha: 0.48 + Math.random() * 0.38, colorIdx }
    case 'fireflies':
      return { x, y: Math.random() * Math.max(1, height), vx: (Math.random() - 0.5) * 16, vy: (Math.random() - 0.5) * 12, size: 1.8 + Math.random() * 2.8, phase: Math.random() * Math.PI * 2, rot: 0, vRot: 0, alpha: 0.35 + Math.random() * 0.55, colorIdx }
    case 'stars':
      return { x, y: Math.random() * Math.max(1, height), vx: 0, vy: 0, size: 1 + Math.random() * 2, phase: Math.random() * Math.PI * 2, rot: 0, vRot: 0, alpha: 0.25 + Math.random() * 0.65, colorIdx }
  }
}

export class AmbientParticlesRenderer {
  private kind: AmbientParticleKind = 'none'
  private particles: AmbientParticle[] = []
  private lastW = 0
  private lastH = 0
  private timeSec = 0

  reset(): void {
    this.particles = []
  }

  stepAndDraw(
    ctx: Canvas2DContext,
    kind: AmbientParticleKind,
    width: number,
    height: number,
    dtMs: number,
    reduceMotion = false,
  ): void {
    if (kind === 'none' || reduceMotion || width <= 0 || height <= 0) {
      if (this.kind !== 'none') {
        this.kind = 'none'
        this.particles = []
      }
      return
    }

    if (kind !== this.kind || Math.abs(width - this.lastW) > 40 || Math.abs(height - this.lastH) > 40 || this.particles.length === 0) {
      this.kind = kind
      this.lastW = width
      this.lastH = height
      this.particles = Array.from({ length: MAX_AMBIENT_PARTICLES }, () => createParticle(kind, width, height, true))
    }

    const dt = Math.min(0.05, Math.max(0.001, dtMs / 1000))
    this.timeSec += dt
    const colors = PALETTES[kind]

    ctx.save()
    for (let i = 0; i < this.particles.length; i += 1) {
      const p = this.particles[i]
      if (kind === 'stars') {
        const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(this.timeSec * 1.4 + p.phase))
        ctx.globalAlpha = p.alpha * twinkle
        ctx.fillStyle = colors[p.colorIdx]
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
        ctx.fill()
        continue
      }

      if (kind === 'fireflies') {
        p.x += (p.vx + Math.sin(this.timeSec * 0.9 + p.phase) * 8) * dt
        p.y += (p.vy + Math.cos(this.timeSec * 0.7 + p.phase) * 6) * dt
        if (p.x < -12) p.x = width + 12
        if (p.x > width + 12) p.x = -12
        if (p.y < -12) p.y = height + 12
        if (p.y > height + 12) p.y = -12
        const pulse = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(this.timeSec * 2.2 + p.phase))
        ctx.globalAlpha = p.alpha * pulse
        ctx.fillStyle = colors[p.colorIdx]
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size * 1.8, 0, Math.PI * 2)
        ctx.fill()
        continue
      }

      const sway = Math.sin(this.timeSec * 1.6 + p.phase) * (kind === 'snow' ? 14 : 24)
      p.x += (p.vx + sway) * dt
      p.y += p.vy * dt
      p.rot += p.vRot * dt

      if (p.y > height + 20 || p.x < -28 || p.x > width + 28) {
        this.particles[i] = createParticle(kind, width, height, false)
        continue
      }

      ctx.globalAlpha = p.alpha
      ctx.fillStyle = colors[p.colorIdx]
      if (kind === 'snow') {
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
        ctx.fill()
      } else {
        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.rotate(p.rot)
        ctx.beginPath()
        ctx.ellipse(0, 0, p.size, p.size * (kind === 'petals' ? 0.58 : 0.45), 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
    }
    ctx.restore()
  }
}
