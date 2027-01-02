<script setup lang="ts">
import type { BookTheoryBlock } from '../../types/book'
import { resolveBookAssetUrl } from '../../modules/books/bookLoader'

const props = defineProps<{
  bookId?: string
  blocks: BookTheoryBlock[]
}>()

function resolveFigureUrl(imagePath: string): string {
  return props.bookId ? resolveBookAssetUrl(props.bookId, imagePath) : imagePath
}

// 15 consecutive white keys from G3 (Sol3) to G5 (Sol5) for the Treble Clef diagram (Méthode Rose p.11)
const trebleKeys = [
  { label: 'Sol', pitch: 'G3', staffY: 96, ledger: [84, 96] },
  { label: 'La', pitch: 'A3', staffY: 90, ledger: [84] },
  { label: 'Si', pitch: 'B3', staffY: 84, ledger: [84] },
  { label: 'Do', pitch: 'C4', staffY: 78, ledger: [78] },
  { label: 'Re', pitch: 'D4', staffY: 72, ledger: [] },
  { label: 'Mi', pitch: 'E4', staffY: 66, ledger: [] },
  { label: 'Fa', pitch: 'F4', staffY: 60, ledger: [] },
  { label: 'Sol', pitch: 'G4', staffY: 54, ledger: [] },
  { label: 'La', pitch: 'A4', staffY: 48, ledger: [] },
  { label: 'Si', pitch: 'B4', staffY: 42, ledger: [] },
  { label: 'Do', pitch: 'C5', staffY: 36, ledger: [] },
  { label: 'Re', pitch: 'D5', staffY: 30, ledger: [] },
  { label: 'Mi', pitch: 'E5', staffY: 24, ledger: [] },
  { label: 'Fa', pitch: 'F5', staffY: 18, ledger: [] },
  { label: 'Sol', pitch: 'G5', staffY: 12, ledger: [] },
]

// Indices (left white key) that have a black key to their right
const blackKeyAfter = new Set([0, 1, 3, 4, 5, 7, 8, 10, 11, 12])

// 15 consecutive white keys from F2 (Fa2) to F4 (Fa4) for the Bass Clef diagram (Méthode Rose p.17)
const bassKeys = [
  { label: 'Fa', pitch: 'F2', staffY: 66, ledger: [] },
  { label: 'Sol', pitch: 'G2', staffY: 60, ledger: [] },
  { label: 'La', pitch: 'A2', staffY: 54, ledger: [] },
  { label: 'Si', pitch: 'B2', staffY: 48, ledger: [] },
  { label: 'Do', pitch: 'C3', staffY: 42, ledger: [] },
  { label: 'Re', pitch: 'D3', staffY: 36, ledger: [] },
  { label: 'Mi', pitch: 'E3', staffY: 30, ledger: [] },
  { label: 'Fa', pitch: 'F3', staffY: 24, ledger: [] },
  { label: 'Sol', pitch: 'G3', staffY: 18, ledger: [] },
  { label: 'La', pitch: 'A3', staffY: 12, ledger: [] },
  { label: 'Si', pitch: 'B3', staffY: 6, ledger: [] },
  { label: 'Do', pitch: 'C4', staffY: 0, ledger: [0] },
  { label: 'Re', pitch: 'D4', staffY: -6, ledger: [0] },
  { label: 'Mi', pitch: 'E4', staffY: -12, ledger: [-12, 0] },
  { label: 'Fa', pitch: 'F4', staffY: -18, ledger: [-12, 0] },
]

// Indices (left white key) that have a black key to their right for bassKeys starting at F2
const bassBlackKeyAfter = new Set([0, 1, 2, 4, 5, 7, 8, 9, 11, 12])

const restSymbols = ['𝄻', '𝄼', '𝄽']
const accidentalSymbols = ['♯', '♭', '♮']
const dynamicsSymbols = ['p', 'mf', 'f', 'cresc. <', 'dim. >']
const postureIcons = ['fa-chair', 'fa-person', 'fa-hand']
const rhythmSymbols = ['𝅝', '𝅗𝅥', '♩']
const rhythmPatterns = [
  { id: 'A', meter: 'C', values: [2, 2, 2, 2, 2, 2, 2, 2], accents: [0, 4], beams: [[0, 3], [4, 7]] },
  { id: 'B', meter: '3/8', values: [3, 1, 1, 1, 3, 1, 1, 1], accents: [0, 4], beams: [[0, 3], [1, 3], [4, 7], [5, 7]] },
  { id: 'C', meter: '3/4', values: [2, 2, 4, 4], accents: [2, 3], beams: [[0, 1]] },
  { id: 'D', meter: '3/4', values: [4, 2, 2, 4], accents: [0], beams: [[1, 2]] },
  { id: 'E', meter: '3/4', values: [4, 4, 2, 2], accents: [0, 1], beams: [[2, 3]] },
]

function rhythmLabel(pattern: typeof rhythmPatterns[number]) {
  const values = pattern.values.map((v, i) => (pattern.accents.includes(i) ? '>' : '') + ['', '1/16', '1/8', '3/16', '1/4'][v])
  return `${pattern.id}, ${pattern.meter === 'C' ? '4/4' : pattern.meter}: ${values.join(' ')}`
}

function rhythmNoteX(index: number, meter: string) {
  return 67 + index * 25 + (meter === 'C' || meter === '3/8' ? Math.floor(index / 4) * 12 : 0)
}
</script>

<template>
  <div class="theory-blocks">
    <template v-for="(block, index) in blocks" :key="index">
      <h2 v-if="block.kind === 'heading' && block.level !== 3" class="theory-h2">{{ block.text }}</h2>
      <h3 v-else-if="block.kind === 'heading'" class="theory-h3">{{ block.text }}</h3>

      <p v-else-if="block.kind === 'paragraph'" class="theory-p">{{ block.text }}</p>

      <div v-else-if="block.kind === 'callout'" class="theory-callout" :class="`tone-${block.tone ?? 'info'}`">
        <div v-if="block.title" class="callout-title">
          <i
            class="fa-solid"
            :class="block.tone === 'tip' ? 'fa-lightbulb' : block.tone === 'note' ? 'fa-music' : 'fa-circle-info'"
            aria-hidden="true"
          />
          <span>{{ block.title }}</span>
        </div>
        <p class="callout-text">{{ block.text }}</p>
      </div>

      <component
        :is="block.ordered ? 'ol' : 'ul'"
        v-else-if="block.kind === 'list'"
        class="theory-list"
      >
        <li v-for="(item, i) in block.items" :key="i">{{ item }}</li>
      </component>

      <div v-else-if="block.kind === 'timeline'" class="theory-timeline">
        <div v-for="(item, i) in block.items" :key="i" class="timeline-item">
          <div class="timeline-dot" aria-hidden="true" />
          <div class="timeline-body">
            <span class="timeline-era">{{ item.era }}</span>
            <h4 class="timeline-title">{{ item.title }}</h4>
            <p class="timeline-desc">{{ item.description }}</p>
          </div>
        </div>
      </div>

      <div
        v-else-if="block.kind === 'figures'"
        class="theory-figures"
        :class="block.columns === 3 ? 'cols-3' : 'cols-2'"
      >
        <figure v-for="(item, i) in block.items" :key="i" class="theory-figure-card">
          <div class="theory-figure-frame">
            <img
              :src="resolveFigureUrl(item.imagePath)"
              :alt="item.alt"
              class="theory-figure-img"
              loading="lazy"
            />
          </div>
          <figcaption v-if="item.caption" class="theory-figure-caption">
            {{ item.caption }}
          </figcaption>
        </figure>
      </div>

      <figure v-else-if="block.kind === 'diagram'" class="theory-diagram">
        <!-- Treble Clef keyboard-to-staff diagram -->
        <div v-if="block.diagramId === 'treble-keyboard'" class="diagram-scroll">
          <svg viewBox="0 0 660 278" class="diagram-svg" role="img" :aria-label="block.caption">
            <!-- White keys -->
            <g>
              <rect
                v-for="(k, ki) in trebleKeys"
                :key="k.pitch"
                :x="62 + ki * 38"
                y="12"
                width="38"
                height="98"
                rx="3"
                class="white-key"
              />
            </g>
            <!-- Black keys -->
            <g>
              <template v-for="(k, ki) in trebleKeys" :key="`b-${k.pitch}`">
                <rect
                  v-if="blackKeyAfter.has(ki)"
                  :x="62 + ki * 38 + 25"
                  y="12"
                  width="24"
                  height="60"
                  rx="2"
                  class="black-key"
                />
              </template>
            </g>
            <!-- Dotted connector lines + labels -->
            <g v-for="(k, ki) in trebleKeys" :key="`lbl-${k.pitch}`">
              <line
                :x1="81 + ki * 38"
                y1="112"
                :x2="81 + ki * 38"
                :y2="162 + k.staffY - 4"
                class="connector-line"
              />
              <text
                :x="81 + ki * 38"
                y="134"
                text-anchor="middle"
                class="key-note-label"
              >
                {{ k.label }}
              </text>
              <text
                :x="81 + ki * 38"
                y="148"
                text-anchor="middle"
                class="key-pitch-label"
              >
                {{ k.pitch }}
              </text>
            </g>
            <!-- Treble Staff lines (y = 180..228, spacing 12) -->
            <g class="staff-lines" transform="translate(0, 162)">
              <line x1="20" y1="18" x2="640" y2="18" />
              <line x1="20" y1="30" x2="640" y2="30" />
              <line x1="20" y1="42" x2="640" y2="42" />
              <line x1="20" y1="54" x2="640" y2="54" />
              <line x1="20" y1="66" x2="640" y2="66" />
              <!-- Treble clef glyph -->
              <text x="26" y="61" class="clef-glyph">𝄞</text>
              <!-- Ledger lines & noteheads -->
              <g v-for="(k, ki) in trebleKeys" :key="`n-${k.pitch}`">
                <line
                  v-for="ly in k.ledger"
                  :key="ly"
                  :x1="81 + ki * 38 - 11"
                  :y1="ly"
                  :x2="81 + ki * 38 + 11"
                  :y2="ly"
                  class="ledger-line"
                />
                <ellipse
                  :cx="81 + ki * 38"
                  :cy="k.staffY"
                  rx="7.5"
                  ry="5.2"
                  class="note-head-whole"
                />
              </g>
            </g>
          </svg>
        </div>

        <!-- Bass Clef keyboard-to-staff diagram (p.17) -->
        <div v-else-if="block.diagramId === 'bass-keyboard'" class="diagram-scroll">
          <svg viewBox="0 0 660 278" class="diagram-svg" role="img" :aria-label="block.caption">
            <g>
              <rect
                v-for="(k, ki) in bassKeys"
                :key="k.pitch"
                :x="62 + ki * 38"
                y="12"
                width="38"
                height="98"
                rx="3"
                class="white-key"
              />
            </g>
            <g>
              <template v-for="(k, ki) in bassKeys" :key="`bb-${k.pitch}`">
                <rect
                  v-if="bassBlackKeyAfter.has(ki)"
                  :x="62 + ki * 38 + 25"
                  y="12"
                  width="24"
                  height="60"
                  rx="2"
                  class="black-key"
                />
              </template>
            </g>
            <g v-for="(k, ki) in bassKeys" :key="`blbl-${k.pitch}`">
              <line
                :x1="81 + ki * 38"
                y1="112"
                :x2="81 + ki * 38"
                :y2="180 + k.staffY - 4"
                class="connector-line"
              />
              <text :x="81 + ki * 38" y="132" text-anchor="middle" class="key-note-label">{{ k.label }}</text>
              <text :x="81 + ki * 38" y="145" text-anchor="middle" class="key-pitch-label">{{ k.pitch }}</text>
            </g>
            <g class="staff-lines" transform="translate(0, 180)">
              <line x1="20" y1="12" x2="640" y2="12" />
              <line x1="20" y1="24" x2="640" y2="24" />
              <line x1="20" y1="36" x2="640" y2="36" />
              <line x1="20" y1="48" x2="640" y2="48" />
              <line x1="20" y1="60" x2="640" y2="60" />
              <text x="26" y="48" class="clef-glyph bass-clef">𝄢</text>
              <g v-for="(k, ki) in bassKeys" :key="`bn-${k.pitch}`">
                <line
                  v-for="ly in k.ledger"
                  :key="ly"
                  :x1="81 + ki * 38 - 11"
                  :y1="ly"
                  :x2="81 + ki * 38 + 11"
                  :y2="ly"
                  class="ledger-line"
                />
                <ellipse
                  :cx="81 + ki * 38"
                  :cy="k.staffY"
                  rx="7.5"
                  ry="5.2"
                  class="note-head-whole"
                />
              </g>
            </g>
          </svg>
        </div>

        <!-- Rest values card (p.32) -->
        <div v-else-if="block.diagramId === 'rests-values'" class="posture-grid">
          <div v-for="(item, i) in block.rows" :key="item.name" class="posture-card">
            <span class="symbol-badge">{{ restSymbols[i] }}</span>
            <strong>{{ item.name }} ({{ item.beats }})</strong>
            <span>{{ item.desc }}</span>
          </div>
        </div>

        <!-- Accidentals card (p.30/40/52) -->
        <div v-else-if="block.diagramId === 'accidentals'" class="posture-grid">
          <div v-for="(item, i) in block.rows" :key="item.name" class="posture-card">
            <span class="symbol-badge">{{ accidentalSymbols[i] }}</span>
            <strong>{{ item.name }}</strong>
            <span>{{ item.desc }}</span>
          </div>
        </div>

        <!-- Dynamics scale card (p.56) -->
        <div v-else-if="block.diagramId === 'dynamics-scale'" class="dynamics-grid">
          <div v-for="(item, i) in block.rows" :key="item.name" class="dynamics-card">
            <span class="dyn-sym">{{ dynamicsSymbols[i] }}</span>
            <strong>{{ item.name }}</strong>
            <span>{{ item.desc }}</span>
          </div>
        </div>

        <div v-else-if="block.diagramId === 'rhythm-patterns'" class="rhythm-patterns" dir="ltr">
          <svg
            v-for="pattern in rhythmPatterns"
            :key="pattern.id"
            :viewBox="`0 0 ${pattern.values.length > 4 ? 282 : 170} 70`"
            class="rhythm-pattern"
            role="img"
            :aria-label="rhythmLabel(pattern)"
            direction="ltr"
          >
            <text x="10" y="40">{{ pattern.id }}</text>
            <text v-if="pattern.meter === 'C'" x="35" y="40">C</text>
            <template v-else>
              <text x="35" y="34">{{ pattern.meter[0] }}</text>
              <text x="35" y="48">{{ pattern.meter[2] }}</text>
            </template>
            <g v-for="(value, i) in pattern.values" :key="i" :transform="`translate(${rhythmNoteX(i, pattern.meter)} 0)`" fill="currentColor">
              <ellipse cy="52" rx="7" ry="4.5" transform="rotate(-20 0 52)" />
              <path d="M6 52 V25" stroke="currentColor" stroke-width="1.6" />
              <circle v-if="value === 3" cx="12" cy="49" r="1.8" />
              <polyline v-if="pattern.accents.includes(i)" points="-5,7 8,11 -5,15" fill="none" stroke="currentColor" stroke-width="1.6" />
            </g>
            <line
              v-for="([start, end], i) in pattern.beams" :key="`beam-${i}`"
              :x1="rhythmNoteX(start, pattern.meter) + 5" :x2="rhythmNoteX(end, pattern.meter) + 7"
              :transform="pattern.id === 'B' && (start === 1 || start === 5) ? 'translate(0 7)' : undefined"
              y1="25" y2="25" stroke="currentColor" stroke-width="4"
            />
            <path v-if="pattern.id === 'B'" d="M161 21 V58" stroke="currentColor" stroke-dasharray="3 3" />
          </svg>
        </div>

        <!-- Rhythm Values diagram -->
        <div v-else-if="block.diagramId === 'rhythm-values'" class="rhythm-card">
          <div class="meter-pills">
            <div class="meter-pill">
              <span class="meter-sig">4/4</span>
              <span class="meter-eq">=</span>
              <span class="meter-sig common">C</span>
              <span class="meter-desc">{{ block.meters?.[0] }}</span>
            </div>
            <div class="meter-pill">
              <span class="meter-sig">3/4</span>
              <span class="meter-desc">{{ block.meters?.[1] }}</span>
            </div>
          </div>
          <div class="rhythm-grid">
            <div v-for="(row, i) in block.rows" :key="row.name" class="rhythm-row">
              <div class="rhythm-label">
                <strong>{{ row.name }}</strong>
                <span>{{ row.beats }}</span>
              </div>
              <div class="rhythm-bars">
                <div
                  v-for="b in (2 ** i)"
                  :key="b"
                  class="rhythm-bar"
                  :style="{ gridColumn: `span ${4 / (2 ** i)}` }"
                >
                  <span class="bar-symbol">
                    {{ rhythmSymbols[i] }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Posture tips card -->
        <div v-else-if="block.diagramId === 'posture-tips'" class="posture-grid">
          <div v-for="(item, i) in block.rows" :key="item.name" class="posture-card">
            <i class="fa-solid" :class="postureIcons[i]" aria-hidden="true" />
            <strong>{{ item.name }}</strong>
            <span>{{ item.desc }}</span>
          </div>
        </div>

        <figcaption v-if="block.caption" class="diagram-caption">{{ block.caption }}</figcaption>
      </figure>
    </template>
  </div>
</template>

<style scoped>
.theory-blocks {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.theory-h2 {
  margin: 8px 0 0;
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--color-text-primary);
}

.theory-h3 {
  margin: 4px 0 0;
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--color-text-primary);
}

.theory-p {
  margin: 0;
  font-size: 0.96rem;
  line-height: 1.65;
  color: var(--color-text-primary);
}

.theory-list {
  margin: 0;
  padding-left: 22px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.95rem;
  line-height: 1.55;
  color: var(--color-text-primary);
}

.theory-callout {
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-default);
  border-left-width: 4px;
}

.tone-info {
  border-left-color: var(--color-info);
}

.tone-tip {
  border-left-color: var(--color-accent-green);
}

.tone-note {
  border-left-color: var(--color-accent-amber);
}

.callout-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 0.92rem;
  margin-bottom: 4px;
  color: var(--color-text-primary);
}

.callout-text {
  margin: 0;
  font-size: 0.92rem;
  line-height: 1.55;
  color: var(--color-text-primary);
}

.theory-timeline {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-left: 16px;
  border-left: 2px solid var(--color-border-default);
}

.timeline-item {
  position: relative;
  display: flex;
  gap: 12px;
}

.timeline-dot {
  position: absolute;
  left: -22px;
  top: 6px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--color-btn-primary-bg);
  border: 2px solid var(--color-bg-card);
}

.timeline-body {
  flex: 1;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
}

.timeline-era {
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--color-text-secondary);
}

.timeline-title {
  margin: 2px 0 4px;
  font-size: 1rem;
  font-weight: 700;
  color: var(--color-text-primary);
}

.timeline-desc {
  margin: 0;
  font-size: 0.9rem;
  line-height: 1.5;
  color: var(--color-text-primary);
}

.theory-diagram {
  margin: 4px 0;
  padding: 16px;
  border-radius: 14px;
  background: var(--color-bg-card);
  border: 1px solid var(--color-border-default);
}

.diagram-scroll {
  overflow-x: auto;
}

.diagram-svg {
  width: 100%;
  min-width: 560px;
  height: auto;
  display: block;
}

.white-key {
  fill: #f8f9fa;
  stroke: #8c939e;
  stroke-width: 1.2;
}

.black-key {
  fill: #20242a;
  stroke: #111318;
  stroke-width: 1;
}

.connector-line {
  stroke: var(--color-text-muted);
  stroke-width: 1;
  stroke-dasharray: 2 3;
}

.key-note-label {
  fill: var(--color-text-primary);
  font-size: 12px;
  font-weight: 700;
}

.key-pitch-label {
  fill: var(--color-text-secondary);
  font-size: 10px;
}

.staff-lines line {
  stroke: var(--color-text-primary);
  stroke-width: 1.2;
  opacity: 0.75;
}

.clef-glyph {
  fill: var(--color-text-primary);
  font-size: 64px;
  font-family: 'Noto Music', 'Bravura', serif;
}

.bass-clef {
  font-size: 46px;
}

.symbol-badge {
  font-size: 2rem;
  line-height: 1;
  font-weight: 700;
  color: var(--color-btn-primary-bg);
  font-family: 'Noto Music', 'Bravura', Georgia, serif;
}

.dynamics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 10px;
}

.dynamics-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 4px;
  padding: 12px 10px;
  border-radius: 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
  font-size: 0.85rem;
}

.dyn-sym {
  font-family: Georgia, serif;
  font-style: italic;
  font-weight: 800;
  font-size: 1.3rem;
  color: var(--color-btn-primary-bg);
}

.dynamics-card span:last-child {
  font-size: 0.78rem;
  color: var(--color-text-secondary);
}

.ledger-line {
  stroke: var(--color-text-primary);
  stroke-width: 1.4;
}

.note-head-whole {
  fill: var(--color-bg-card);
  stroke: var(--color-text-primary);
  stroke-width: 2.4;
}

.rhythm-patterns {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.25rem 0.5rem;
}

.rhythm-pattern {
  width: min(100%, 300px);
  height: 66px;
  color: var(--color-text-primary);
  overflow: visible;
}

.rhythm-pattern text {
  fill: currentColor;
  font-size: 11px;
}

.rhythm-card {

  display: flex;
  flex-direction: column;
  gap: 14px;
}

.meter-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.meter-pill {
  flex: 1;
  min-width: 220px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
}

.meter-sig {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 34px;
  padding: 0 6px;
  border-radius: 8px;
  background: var(--color-btn-primary-bg);
  color: var(--color-btn-primary-text);
  font-weight: 800;
  font-size: 0.95rem;
}

.meter-sig.common {
  font-family: Georgia, serif;
}

.meter-eq {
  font-weight: 700;
  color: var(--color-text-secondary);
}

.meter-desc {
  font-size: 0.88rem;
  color: var(--color-text-primary);
}

.rhythm-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rhythm-row {
  display: grid;
  grid-template-columns: 180px 1fr;
  gap: 12px;
  align-items: center;
}

.rhythm-label {
  display: flex;
  flex-direction: column;
  font-size: 0.86rem;
  color: var(--color-text-primary);
}

.rhythm-label span {
  font-size: 0.78rem;
  color: var(--color-text-secondary);
}

.rhythm-bars {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
}

.rhythm-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 38px;
  border-radius: 8px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-default);
}

.bar-symbol {
  font-size: 1.5rem;
  line-height: 1;
  color: var(--color-text-primary);
}

.posture-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
}

.posture-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 14px;
  border-radius: 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
  font-size: 0.88rem;
  color: var(--color-text-primary);
}

.posture-card i {
  font-size: 1.25rem;
  color: var(--color-btn-primary-bg);
}

.posture-card span {
  color: var(--color-text-secondary);
  line-height: 1.45;
}

.diagram-caption {
  margin-top: 10px;
  text-align: center;
  font-size: 0.84rem;
  font-style: italic;
  color: var(--color-text-secondary);
}

.theory-figures {
  display: grid;
  gap: 14px;
  margin: 8px 0;
}

.theory-figures.cols-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.theory-figures.cols-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.theory-figure-card {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 12px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
}

.theory-figure-frame {
  border-radius: 8px;
  overflow: hidden;
  background: #faf8f3;
  border: 1px solid rgba(0, 0, 0, 0.08);
}

.theory-figure-img {
  display: block;
  width: 100%;
  height: auto;
  object-fit: contain;
}

.theory-figure-caption {
  font-size: 0.85rem;
  line-height: 1.45;
  color: var(--color-text-secondary);
}

@media (max-width: 720px) {
  .theory-figures.cols-3 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 640px) {
  .rhythm-row {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}

@media (max-width: 540px) {
  .theory-figures.cols-2,
  .theory-figures.cols-3 {
    grid-template-columns: 1fr;
  }
}
</style>
