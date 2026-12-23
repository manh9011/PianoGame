import {
  compilePdtaBytes,
  createBlobSource,
  parseSF2FromBlob,
  pickDefaultPresetKey,
  summarizePresets,
  SF2_PARSER_VERSION,
  SF2_SAMPLE_TYPE_VORBIS,
  type BinarySliceSource,
  type CompiledSF2,
  type SF2CompiledZone,
  type SF2Preset,
  type SF2PresetSummary,
} from './sf2Parser';
import {
  BUILTIN_SOUNDFONT_FILE,
  BUILTIN_SOUNDFONT_ID,
  BUILTIN_SOUNDFONT_NAME,
  getBuiltInSoundFontUrl,
} from './soundfontSource';

const DB_NAME = 'pianogame-sf2-cache-v1';
const DB_VERSION = 2;
const STORE_FONTS = 'fonts';
const STORE_PCM = 'pcm';
const STORE_SUMMARIES = 'summaries';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function defaultDecodeConcurrency(): number {
  const hw = typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
    ? navigator.hardwareConcurrency
    : 6;
  return Math.max(4, Math.min(8, Math.floor(hw)));
}

export interface StoredSoundFontSummary {
  id: string;
  name: string;
  fileName: string;
  fileSize: number;
  smplLength: number;
  addedAt: number;
  presets: SF2PresetSummary[];
  has24BitSamples?: boolean;
  parserVersion?: number;
  isBuiltIn?: boolean;
}

export interface StoredSoundFontRecord extends StoredSoundFontSummary {
  compiled: CompiledSF2;
}

export interface StoredSoundFontSaveResult {
  summary: StoredSoundFontSummary;
  persisted: boolean;
  warning?: string;
}

export interface SampleByteRange {
  key: string;
  start: number;
  end: number;
  sampleRate: number;
  isVorbis: boolean;
}

export interface CoalescedReadChunk {
  byteStart: number;
  byteEnd: number;
  items: SampleByteRange[];
}

export interface HydratedSampleData {
  data: Float32Array;
  sampleRate: number;
}

interface PcmStoreRow {
  id: string;
  smplBlob?: Blob;
  pdtaBlob?: Blob;
  sm24Blob?: Blob;
}

interface SessionEntry {
  record: StoredSoundFontRecord;
  smplBlob: Blob;
  pdtaBlob?: Blob;
  sm24Blob?: Blob;
}

let dbPromise: Promise<IDBDatabase> | null = null;
const sessionFallback = new Map<string, SessionEntry>();

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this environment'));
  }
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_FONTS)) {
        db.createObjectStore(STORE_FONTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_PCM)) {
        db.createObjectStore(STORE_PCM, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_SUMMARIES)) {
        db.createObjectStore(STORE_SUMMARIES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open SoundFont IndexedDB'));
    };
  });
  return dbPromise;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function idbTransactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function toSummary(record: StoredSoundFontRecord): StoredSoundFontSummary {
  return {
    id: record.id,
    name: record.name,
    fileName: record.fileName,
    fileSize: record.fileSize,
    smplLength: record.smplLength,
    addedAt: record.addedAt,
    presets: record.presets,
    has24BitSamples: record.compiled?.has24BitSamples,
    parserVersion: record.compiled?.parserVersion,
    isBuiltIn: record.isBuiltIn,
  };
}

export function makeSoundFontId(fileName: string, fileSize: number): string {
  const base = fileName
    .replace(/\.(sf2|sf3)$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'soundfont';
  return `sf2_${base}_${fileSize}`;
}

export function sampleKeyForZone(zone: Pick<SF2CompiledZone, 'start' | 'end' | 'sampleType'>): string {
  const isVorbis = (zone.sampleType & SF2_SAMPLE_TYPE_VORBIS) !== 0 ? 1 : 0;
  return `${zone.start}:${zone.end}:${isVorbis}`;
}

/**
 * Coalesces nearby 16-bit PCM sample byte ranges into contiguous sequential
 * reads (<= 16 MB each, <= 256 KB gap tolerance), turning hundreds of tiny
 * random Blob reads into 1-4 fast sequential reads.
 */
export function coalescePcmSampleReads(
  zones: readonly SF2CompiledZone[],
  maxGapBytes = 256 * 1024,
  maxChunkBytes = 16 * 1024 * 1024,
): { pcmChunks: CoalescedReadChunk[]; vorbisItems: SampleByteRange[] } {
  const seen = new Map<string, SampleByteRange>();
  for (const z of zones) {
    const isVorbis = (z.sampleType & SF2_SAMPLE_TYPE_VORBIS) !== 0;
    const key = sampleKeyForZone(z);
    if (!seen.has(key)) {
      seen.set(key, {
        key,
        start: z.start,
        end: z.end,
        sampleRate: z.sampleRate,
        isVorbis,
      });
    }
  }

  const pcmItems: SampleByteRange[] = [];
  const vorbisItems: SampleByteRange[] = [];
  for (const item of seen.values()) {
    if (item.isVorbis) vorbisItems.push(item);
    else pcmItems.push(item);
  }

  pcmItems.sort((a, b) => a.start - b.start || a.end - b.end);

  const pcmChunks: CoalescedReadChunk[] = [];
  for (const item of pcmItems) {
    const byteStart = item.start * 2;
    const byteEnd = item.end * 2;
    if (byteEnd <= byteStart) continue;
    const prev = pcmChunks[pcmChunks.length - 1];
    if (
      prev &&
      byteStart <= prev.byteEnd + maxGapBytes &&
      Math.max(prev.byteEnd, byteEnd) - prev.byteStart <= maxChunkBytes
    ) {
      prev.byteEnd = Math.max(prev.byteEnd, byteEnd);
      prev.items.push(item);
    } else {
      pcmChunks.push({ byteStart, byteEnd, items: [item] });
    }
  }

  return { pcmChunks, vorbisItems };
}

/**
 * Coalesces nearby SF3 Ogg Vorbis byte ranges into contiguous sequential reads
 * (<= 16 MB each, <= 256 KB gap tolerance), turning hundreds/thousands of tiny
 * random IndexedDB Blob reads into a handful of fast sequential reads.
 */
export function coalesceVorbisSampleReads(
  vorbisItems: readonly SampleByteRange[],
  maxGapBytes = 256 * 1024,
  maxChunkBytes = 16 * 1024 * 1024,
): CoalescedReadChunk[] {
  const sorted = [...vorbisItems].sort((a, b) => a.start - b.start || a.end - b.end);
  const chunks: CoalescedReadChunk[] = [];
  for (const item of sorted) {
    const byteStart = item.start;
    const byteEnd = item.end;
    if (byteEnd <= byteStart) continue;
    const prev = chunks[chunks.length - 1];
    if (
      prev &&
      byteStart <= prev.byteEnd + maxGapBytes &&
      Math.max(prev.byteEnd, byteEnd) - prev.byteStart <= maxChunkBytes
    ) {
      prev.byteEnd = Math.max(prev.byteEnd, byteEnd);
      prev.items.push(item);
    } else {
      chunks.push({ byteStart, byteEnd, items: [item] });
    }
  }
  return chunks;
}

/** Counts unique PCM & Vorbis samples referenced by a preset. */
export function countPresetUniqueSamples(preset: Pick<SF2Preset, 'zones'>): {
  total: number;
  pcmCount: number;
  vorbisCount: number;
} {
  const seen = new Map<string, boolean>();
  for (const z of preset.zones) {
    const key = sampleKeyForZone(z);
    if (!seen.has(key)) {
      seen.set(key, (z.sampleType & SF2_SAMPLE_TYPE_VORBIS) !== 0);
    }
  }
  let pcmCount = 0;
  let vorbisCount = 0;
  for (const isVorbis of seen.values()) {
    if (isVorbis) vorbisCount++;
    else pcmCount++;
  }
  return { total: seen.size, pcmCount, vorbisCount };
}

/**
 * Picks a compact core set of samples (1 representative mezzo-forte velocity
 * layer every 3 semitones across the playable keyboard, preserving stereo L/R
 * pairs) so huge multi-velocity SF3/SF2 pianos become playable in < 0.3s while
 * the remaining layers stream in seamlessly in the background.
 */
export function selectCorePresetSampleKeys(
  preset: Pick<SF2Preset, 'zones'>,
  maxCoreSamples = 72,
): Set<string> {
  const keys = new Set<string>();
  const zones = preset.zones;
  if (zones.length === 0) return keys;

  let minKey = 127;
  let maxKey = 0;
  for (const z of zones) {
    if (z.keyLo < minKey) minKey = z.keyLo;
    if (z.keyHi > maxKey) maxKey = z.keyHi;
  }
  const lo = Math.max(21, Math.min(minKey, 108));
  const hi = Math.min(108, Math.max(maxKey, lo));
  const targetVel = 84; // Representative mezzo-forte layer

  const anchors: number[] = [];
  for (let k = lo; k <= hi; k += 3) anchors.push(k);
  if (anchors[anchors.length - 1] !== hi) anchors.push(hi);
  if (lo <= 60 && hi >= 60 && !anchors.includes(60)) anchors.push(60);
  // Prioritize middle register first so middle-C octaves hydrate earliest
  anchors.sort((a, b) => Math.abs(a - 60) - Math.abs(b - 60));

  const rangeDist = (v: number, rLo: number, rHi: number) => (v < rLo ? rLo - v : v > rHi ? v - rHi : 0);

  for (const midi of anchors) {
    if (keys.size >= maxCoreSamples) break;
    // Match exact key (or nearest key) and prefer primary fast-attack layers
    let bestKeyDist = Infinity;
    for (const z of zones) {
      const d = rangeDist(midi, z.keyLo, z.keyHi);
      if (d < bestKeyDist) bestKeyDist = d;
    }
    const keyMatches = zones.filter((z) => rangeDist(midi, z.keyLo, z.keyHi) === bestKeyDist);
    const fastMatches = keyMatches.filter((z) => z.attackSec < 0.25);
    const pool = fastMatches.length > 0 ? fastMatches : keyMatches;

    let bestVelDist = Infinity;
    for (const z of pool) {
      const d = rangeDist(targetVel, z.velLo, z.velHi);
      if (d < bestVelDist) bestVelDist = d;
    }
    for (const z of pool) {
      if (rangeDist(targetVel, z.velLo, z.velHi) === bestVelDist) {
        keys.add(sampleKeyForZone(z));
      }
    }
  }

  return keys;
}

/**
 * Converts little-endian 16-bit signed PCM bytes into normalized [-1, 1) Float32Array.
 */
export function decodeInt16PcmInto(
  bytes: Uint8Array,
  byteOffset: number,
  sampleCount: number,
  target: Float32Array,
): void {
  const absOffset = bytes.byteOffset + byteOffset;
  const scale = 1 / 32768;
  if (IS_LITTLE_ENDIAN && (absOffset & 1) === 0) {
    const src = new Int16Array(bytes.buffer, absOffset, sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      target[i] = src[i] * scale;
    }
    return;
  }
  const view = new DataView(bytes.buffer, absOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    target[i] = view.getInt16(i * 2, true) * scale;
  }
}

/**
 * Reconstructs SF2.04 24-bit signed PCM (`smpl` 16-bit MSB + `sm24` 8-bit LSB)
 * into normalized [-1, 1) Float32Array: `((int16 << 8) | sm24Byte) / 8388608`.
 */
export function decodeInt24PcmInto(
  smplBytes: Uint8Array,
  smplByteOffset: number,
  sm24Bytes: Uint8Array,
  sm24ByteOffset: number,
  sampleCount: number,
  target: Float32Array,
): void {
  const absOffset = smplBytes.byteOffset + smplByteOffset;
  const scale = 1 / 8388608;
  if (IS_LITTLE_ENDIAN && (absOffset & 1) === 0) {
    const src16 = new Int16Array(smplBytes.buffer, absOffset, sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      const sample24 = (src16[i] << 8) | sm24Bytes[sm24ByteOffset + i];
      target[i] = sample24 * scale;
    }
    return;
  }
  const view = new DataView(smplBytes.buffer, absOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    const sample24 = (view.getInt16(i * 2, true) << 8) | sm24Bytes[sm24ByteOffset + i];
    target[i] = sample24 * scale;
  }
}

/**
 * Crossfades the end of a sample loop smoothly into the audio immediately
 * preceding `startLoop` so lossy SF3 (Ogg Vorbis) or resampled loops wrap
 * seamlessly without buzzing or clicking at the loop boundary.
 */
export function smoothLoopSeam(
  data: Float32Array,
  startLoop: number,
  endLoop: number,
  sampleRate: number,
  force = false,
): boolean {
  const sIdx = Math.max(0, Math.min(data.length - 1, Math.round(startLoop)));
  const eIdx = Math.max(sIdx + 1, Math.min(data.length, Math.round(endLoop)));
  const loopLen = eIdx - sIdx;
  if (loopLen < 16) return false;

  const seamJump = Math.abs(data[eIdx - 1] - data[sIdx]);
  if (!force && seamJump < 0.008) return false;

  const maxXfade = Math.min(Math.floor(sampleRate * 0.005), Math.floor(loopLen * 0.2), sIdx);
  if (maxXfade >= 4) {
    for (let k = 0; k < maxXfade; k++) {
      const w = 0.5 * (1 - Math.cos((Math.PI * (k + 1)) / (maxXfade + 1)));
      const dst = eIdx - maxXfade + k;
      const src = sIdx - maxXfade + k;
      data[dst] = data[dst] * (1 - w) + data[src] * w;
    }
    return true;
  }

  // Fallback when loop starts near sample 0: gentle 4-sample bridge to data[sIdx]
  const bridge = Math.min(6, Math.floor(loopLen * 0.2));
  const target = data[sIdx];
  for (let k = 0; k < bridge; k++) {
    const w = (k + 1) / (bridge + 1);
    const dst = eIdx - bridge + k;
    data[dst] = data[dst] * (1 - w) + target * w;
  }
  return true;
}

/**
 * Hydrates audio samples referenced by a single preset from `smplSource`.
 * Supports coalesced pipelined chunk reads, parallel Vorbis decoding, optional
 * key filtering for 2-tier progressive hydration, and incremental callbacks.
 */
export async function hydratePresetSamples(
  preset: SF2Preset,
  smplSource: BinarySliceSource,
  options?: {
    sm24Source?: BinarySliceSource | null;
    createBuffer?: (length: number, sampleRate: number) => AudioBuffer;
    decodeVorbis?: (encoded: ArrayBuffer, sampleRate?: number) => Promise<AudioBuffer>;
    isCancelled?: () => boolean;
    onlySampleKeys?: ReadonlySet<string>;
    skipSampleKeys?: ReadonlySet<string>;
    concurrency?: number;
    onSampleDecoded?: (
      key: string,
      buffer: AudioBuffer | null,
      raw: HydratedSampleData | null,
      doneCount: number,
      totalCount: number,
    ) => void;
  },
): Promise<{
  buffers: Map<string, AudioBuffer>;
  rawPcm: Map<string, HydratedSampleData>;
}> {
  const buffers = new Map<string, AudioBuffer>();
  const rawPcm = new Map<string, HydratedSampleData>();
  const onlyKeys = options?.onlySampleKeys;
  const skipKeys = options?.skipSampleKeys;

  const filteredZones = onlyKeys || skipKeys
    ? preset.zones.filter((z) => {
        const k = sampleKeyForZone(z);
        if (onlyKeys && !onlyKeys.has(k)) return false;
        if (skipKeys && skipKeys.has(k)) return false;
        return true;
      })
    : preset.zones;

  // Map each looped sample key to its first looped zone so seams are smoothed immediately on decode
  const loopedZoneByKey = new Map<string, SF2CompiledZone>();
  for (const zone of filteredZones) {
    if ((zone.sampleModes !== 1 && zone.sampleModes !== 3) || zone.endLoop <= zone.startLoop) continue;
    const key = sampleKeyForZone(zone);
    if (!loopedZoneByKey.has(key)) loopedZoneByKey.set(key, zone);
  }

  const smoothIfLooped = (key: string, buf: AudioBuffer | null, raw: HydratedSampleData | null) => {
    const zone = loopedZoneByKey.get(key);
    if (!zone) return;
    const isVorbis = (zone.sampleType & SF2_SAMPLE_TYPE_VORBIS) !== 0;
    if (buf) {
      const scale = zone.sampleRate > 0 ? buf.sampleRate / zone.sampleRate : 1;
      for (let ch = 0; ch < buf.numberOfChannels; ch++) {
        smoothLoopSeam(buf.getChannelData(ch), zone.startLoop * scale, zone.endLoop * scale, buf.sampleRate, isVorbis);
      }
      return;
    }
    if (raw) {
      smoothLoopSeam(raw.data, zone.startLoop, zone.endLoop, raw.sampleRate, isVorbis);
    }
  };

  // For sparse Tier 1 passes, use a tighter gap tolerance so we only read the needed samples from disk
  const gapTolerance = onlyKeys ? 64 * 1024 : 256 * 1024;
  const { pcmChunks, vorbisItems } = coalescePcmSampleReads(filteredZones, gapTolerance);
  const useSm24 = Boolean(options?.sm24Source && options.sm24Source.size >= Math.floor(smplSource.size / 2));
  const totalPcmItems = pcmChunks.reduce((acc, c) => acc + c.items.length, 0);
  const totalTargetItems = totalPcmItems + (options?.decodeVorbis ? vorbisItems.length : 0);
  let doneCount = 0;

  // Pipeline PCM chunk reads: prefetch chunk i+1 while CPU decodes chunk i
  const readPcmChunk = (chunk: CoalescedReadChunk) => {
    const sm24Start = chunk.byteStart >> 1;
    const sm24Len = (chunk.byteEnd - chunk.byteStart) >> 1;
    return useSm24 && options?.sm24Source
      ? Promise.all([
          smplSource.read(chunk.byteStart, chunk.byteEnd - chunk.byteStart),
          options.sm24Source.read(sm24Start, sm24Len),
        ])
      : smplSource.read(chunk.byteStart, chunk.byteEnd - chunk.byteStart).then((b) => [b, null] as const);
  };

  let nextPcmRead = pcmChunks.length > 0 ? readPcmChunk(pcmChunks[0]) : null;
  for (let cIdx = 0; cIdx < pcmChunks.length; cIdx++) {
    if (options?.isCancelled?.()) return { buffers, rawPcm };
    const chunk = pcmChunks[cIdx];
    const [chunkBytes, sm24ChunkBytes] = await nextPcmRead!;
    nextPcmRead = cIdx + 1 < pcmChunks.length && !options?.isCancelled?.()
      ? readPcmChunk(pcmChunks[cIdx + 1])
      : null;
    if (options?.isCancelled?.()) return { buffers, rawPcm };

    const sm24Start = chunk.byteStart >> 1;
    for (const item of chunk.items) {
      const relByteStart = item.start * 2 - chunk.byteStart;
      const sampleCount = item.end - item.start;
      if (relByteStart < 0 || relByteStart + sampleCount * 2 > chunkBytes.byteLength || sampleCount <= 0) {
        continue;
      }
      const relSm24Start = item.start - sm24Start;
      const canDecode24 = Boolean(
        sm24ChunkBytes &&
        relSm24Start >= 0 &&
        relSm24Start + sampleCount <= sm24ChunkBytes.byteLength,
      );
      if (options?.createBuffer) {
        const audioBuf = options.createBuffer(sampleCount, item.sampleRate);
        const target = audioBuf.getChannelData(0);
        if (canDecode24 && sm24ChunkBytes) {
          decodeInt24PcmInto(chunkBytes, relByteStart, sm24ChunkBytes, relSm24Start, sampleCount, target);
        } else {
          decodeInt16PcmInto(chunkBytes, relByteStart, sampleCount, target);
        }
        smoothIfLooped(item.key, audioBuf, null);
        buffers.set(item.key, audioBuf);
        doneCount++;
        options.onSampleDecoded?.(item.key, audioBuf, null, doneCount, totalTargetItems);
      } else {
        const data = new Float32Array(sampleCount);
        if (canDecode24 && sm24ChunkBytes) {
          decodeInt24PcmInto(chunkBytes, relByteStart, sm24ChunkBytes, relSm24Start, sampleCount, data);
        } else {
          decodeInt16PcmInto(chunkBytes, relByteStart, sampleCount, data);
        }
        const raw: HydratedSampleData = { data, sampleRate: item.sampleRate };
        smoothIfLooped(item.key, null, raw);
        rawPcm.set(item.key, raw);
        doneCount++;
        options?.onSampleDecoded?.(item.key, null, raw, doneCount, totalTargetItems);
      }
    }
  }

  // Coalesced, pipelined, parallel SF3 Ogg Vorbis decoding
  if (vorbisItems.length > 0 && options?.decodeVorbis) {
    const decodeVorbis = options.decodeVorbis;
    const concurrency = Math.max(1, Math.min(16, Math.floor(options.concurrency ?? defaultDecodeConcurrency())));
    const vorbisChunks = coalesceVorbisSampleReads(vorbisItems, gapTolerance);

    if (onlyKeys && vorbisChunks.length > 8) {
      // Sparse Tier 1: read & decode small slices concurrently so we don't serialize 30+ small IDB reads
      let cursor = 0;
      const workers = Array.from({ length: Math.min(concurrency, vorbisChunks.length) }, async () => {
        while (true) {
          if (options.isCancelled?.()) return;
          const idx = cursor++;
          if (idx >= vorbisChunks.length) return;
          const chunk = vorbisChunks[idx];
          const chunkBytes = await smplSource.read(chunk.byteStart, chunk.byteEnd - chunk.byteStart);
          if (options.isCancelled?.()) return;
          for (const item of chunk.items) {
            if (options.isCancelled?.()) return;
            const relStart = item.start - chunk.byteStart;
            const byteLen = item.end - item.start;
            if (relStart < 0 || byteLen <= 0 || relStart + byteLen > chunkBytes.byteLength) continue;
            const copy = chunkBytes.buffer.slice(
              chunkBytes.byteOffset + relStart,
              chunkBytes.byteOffset + relStart + byteLen,
            ) as ArrayBuffer;
            try {
              const decoded = await decodeVorbis(copy, item.sampleRate);
              if (options.isCancelled?.()) return;
              smoothIfLooped(item.key, decoded, null);
              buffers.set(item.key, decoded);
              doneCount++;
              options.onSampleDecoded?.(item.key, decoded, null, doneCount, totalTargetItems);
            } catch {
              doneCount++;
              // Ignore individual corrupt Vorbis sample so remaining keys remain playable
            }
          }
        }
      });
      await Promise.all(workers);
    } else {
      // Dense full / Tier 2 pass: pipeline sequential 16 MB chunk reads & saturate CPU decode pool
      let nextVorbisRead = vorbisChunks.length > 0
        ? smplSource.read(vorbisChunks[0].byteStart, vorbisChunks[0].byteEnd - vorbisChunks[0].byteStart)
        : null;
      for (let cIdx = 0; cIdx < vorbisChunks.length; cIdx++) {
        if (options.isCancelled?.()) return { buffers, rawPcm };
        const chunk = vorbisChunks[cIdx];
        const chunkBytes = await nextVorbisRead!;
        nextVorbisRead = cIdx + 1 < vorbisChunks.length && !options.isCancelled?.()
          ? smplSource.read(
              vorbisChunks[cIdx + 1].byteStart,
              vorbisChunks[cIdx + 1].byteEnd - vorbisChunks[cIdx + 1].byteStart,
            )
          : null;
        if (options.isCancelled?.()) return { buffers, rawPcm };

        let itemCursor = 0;
        const workerCount = Math.min(concurrency, chunk.items.length);
        const workers = Array.from({ length: workerCount }, async () => {
          while (true) {
            if (options.isCancelled?.()) return;
            const idx = itemCursor++;
            if (idx >= chunk.items.length) return;
            const item = chunk.items[idx];
            const relStart = item.start - chunk.byteStart;
            const byteLen = item.end - item.start;
            if (relStart < 0 || byteLen <= 0 || relStart + byteLen > chunkBytes.byteLength) continue;
            const copy = chunkBytes.buffer.slice(
              chunkBytes.byteOffset + relStart,
              chunkBytes.byteOffset + relStart + byteLen,
            ) as ArrayBuffer;
            try {
              const decoded = await decodeVorbis(copy, item.sampleRate);
              if (options.isCancelled?.()) return;
              smoothIfLooped(item.key, decoded, null);
              buffers.set(item.key, decoded);
              doneCount++;
              options.onSampleDecoded?.(item.key, decoded, null, doneCount, totalTargetItems);
            } catch {
              doneCount++;
              // Ignore individual corrupt Vorbis sample so remaining keys remain playable
            }
          }
        });
        await Promise.all(workers);
      }
    }
  }

  return { buffers, rawPcm };
}

/**
 * Parses an uploaded `.sf2` / `.sf3` File, caches its compiled metadata + raw `smpl`
 * PCM Blob in IndexedDB (falling back to session memory if IDB quota/privacy blocks it).
 */
export async function importAndCacheSoundFont(
  file: File,
  onProgress?: (message: string) => void,
): Promise<StoredSoundFontSaveResult> {
  onProgress?.(`Parsing ${file.name}...`);
  const compiled = await parseSF2FromBlob(file, file.name);
  const id = makeSoundFontId(file.name, file.size);
  const smplBlob = file.slice(compiled.smplOffset, compiled.smplOffset + compiled.smplLength);
  const pdtaBlob = compiled.pdtaOffset !== undefined && compiled.pdtaLength
    ? file.slice(compiled.pdtaOffset, compiled.pdtaOffset + compiled.pdtaLength)
    : undefined;
  const sm24Blob = compiled.has24BitSamples && compiled.sm24Offset !== undefined && compiled.sm24Length
    ? file.slice(compiled.sm24Offset, compiled.sm24Offset + compiled.sm24Length)
    : undefined;

  const record: StoredSoundFontRecord = {
    id,
    name: compiled.name,
    fileName: file.name,
    fileSize: file.size,
    smplLength: compiled.smplLength,
    addedAt: Date.now(),
    presets: summarizePresets(compiled),
    has24BitSamples: compiled.has24BitSamples,
    parserVersion: compiled.parserVersion,
    compiled,
  };

  sessionFallback.set(id, { record, smplBlob, pdtaBlob, sm24Blob });

  onProgress?.(`Caching ${compiled.name} to IndexedDB...`);
  try {
    const db = await openDatabase();
    const summary = toSummary(record);
    const stores = db.objectStoreNames.contains(STORE_SUMMARIES)
      ? [STORE_FONTS, STORE_PCM, STORE_SUMMARIES]
      : [STORE_FONTS, STORE_PCM];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore(STORE_FONTS).put(record);
    if (db.objectStoreNames.contains(STORE_SUMMARIES)) {
      tx.objectStore(STORE_SUMMARIES).put(summary);
    }
    const pcmRow: PcmStoreRow = { id, smplBlob };
    if (pdtaBlob) pcmRow.pdtaBlob = pdtaBlob;
    if (sm24Blob) pcmRow.sm24Blob = sm24Blob;
    tx.objectStore(STORE_PCM).put(pcmRow);
    await idbTransactionDone(tx);
    return { summary, persisted: true };
  } catch (err) {
    const errName = err instanceof DOMException ? err.name : '';
    const warning = errName === 'QuotaExceededError'
      ? 'Browser storage full — active for this session only'
      : 'IndexedDB unavailable — active for this session only';
    return { summary: toSummary(record), persisted: false, warning };
  }
}

export async function listStoredSoundFonts(): Promise<StoredSoundFontSummary[]> {
  const merged = new Map<string, StoredSoundFontSummary>();
  for (const [id, entry] of sessionFallback) {
    merged.set(id, toSummary(entry.record));
  }
  try {
    const db = await openDatabase();
    const hasSummaryStore = db.objectStoreNames.contains(STORE_SUMMARIES);
    if (hasSummaryStore) {
      const tx = db.transaction([STORE_SUMMARIES, STORE_FONTS], 'readonly');
      const [summaries, fontCount] = await Promise.all([
        idbRequest<StoredSoundFontSummary[]>(tx.objectStore(STORE_SUMMARIES).getAll()),
        idbRequest<number>(tx.objectStore(STORE_FONTS).count()),
      ]);
      if (summaries.length >= fontCount) {
        for (const s of summaries) {
          if (s && typeof s.id === 'string' && Array.isArray(s.presets)) {
            merged.set(s.id, s);
          }
        }
        return [...merged.values()].sort((a, b) => b.addedAt - a.addedAt);
      }
    }

    // One-time migration fallback from v1 STORE_FONTS -> lightweight STORE_SUMMARIES
    const tx = db.transaction(STORE_FONTS, 'readonly');
    const records = await idbRequest<StoredSoundFontRecord[]>(tx.objectStore(STORE_FONTS).getAll());
    const toBackfill: StoredSoundFontSummary[] = [];
    for (const r of records) {
      if (r && typeof r.id === 'string' && Array.isArray(r.presets)) {
        const s = toSummary(r);
        merged.set(r.id, s);
        toBackfill.push(s);
      }
    }
    if (hasSummaryStore && toBackfill.length > 0) {
      try {
        const wtx = db.transaction(STORE_SUMMARIES, 'readwrite');
        const store = wtx.objectStore(STORE_SUMMARIES);
        for (const s of toBackfill) store.put(s);
        await idbTransactionDone(wtx);
      } catch {
        // Non-fatal: next startup will retry backfill
      }
    }
  } catch {
    // Return session entries if IndexedDB is blocked
  }
  return [...merged.values()].sort((a, b) => b.addedAt - a.addedAt);
}

export async function loadStoredSoundFont(fontId: string): Promise<{
  record: StoredSoundFontRecord;
  smplSource: BinarySliceSource;
  sm24Source?: BinarySliceSource;
} | null> {
  const mem = sessionFallback.get(fontId);
  if (mem) {
    return {
      record: mem.record,
      smplSource: createBlobSource(mem.smplBlob),
      sm24Source: mem.sm24Blob ? createBlobSource(mem.sm24Blob) : undefined,
    };
  }
  try {
    const db = await openDatabase();
    const tx = db.transaction([STORE_FONTS, STORE_PCM], 'readonly');
    const [record, pcmRow] = await Promise.all([
      idbRequest<StoredSoundFontRecord | undefined>(tx.objectStore(STORE_FONTS).get(fontId)),
      idbRequest<PcmStoreRow | undefined>(tx.objectStore(STORE_PCM).get(fontId)),
    ]);
    if (!record || !pcmRow?.smplBlob) return null;

    let finalRecord = record;
    // Transparently recompile cached SoundFont metadata when parser upgrades and pdtaBlob is stored
    if ((record.compiled.parserVersion ?? 1) < SF2_PARSER_VERSION && pcmRow.pdtaBlob) {
      try {
        const pdtaBytes = new Uint8Array(await pcmRow.pdtaBlob.arrayBuffer());
        const recompiled = compilePdtaBytes(pdtaBytes, {
          name: record.compiled.name,
          version: record.compiled.version,
          smplOffset: record.compiled.smplOffset,
          smplLength: record.compiled.smplLength,
          sm24Offset: record.compiled.sm24Offset,
          sm24Length: record.compiled.sm24Length,
          has24BitSamples: Boolean(pcmRow.sm24Blob && pcmRow.sm24Blob.size >= Math.floor(pcmRow.smplBlob.size / 2)),
          pdtaOffset: record.compiled.pdtaOffset,
          pdtaLength: record.compiled.pdtaLength,
        });
        finalRecord = {
          ...record,
          presets: summarizePresets(recompiled),
          has24BitSamples: recompiled.has24BitSamples,
          parserVersion: recompiled.parserVersion,
          compiled: recompiled,
        };
        const upStores = db.objectStoreNames.contains(STORE_SUMMARIES)
          ? [STORE_FONTS, STORE_SUMMARIES]
          : [STORE_FONTS];
        const upTx = db.transaction(upStores, 'readwrite');
        upTx.objectStore(STORE_FONTS).put(finalRecord);
        if (db.objectStoreNames.contains(STORE_SUMMARIES)) {
          upTx.objectStore(STORE_SUMMARIES).put(toSummary(finalRecord));
        }
        await idbTransactionDone(upTx).catch(() => {});
      } catch {
        // Keep existing compiled record if in-place recompile fails
      }
    }

    sessionFallback.set(fontId, {
      record: finalRecord,
      smplBlob: pcmRow.smplBlob,
      pdtaBlob: pcmRow.pdtaBlob,
      sm24Blob: pcmRow.sm24Blob,
    });
    return {
      record: finalRecord,
      smplSource: createBlobSource(pcmRow.smplBlob),
      sm24Source: pcmRow.sm24Blob ? createBlobSource(pcmRow.sm24Blob) : undefined,
    };
  } catch {
    return null;
  }
}

export async function deleteStoredSoundFont(fontId: string): Promise<void> {
  sessionFallback.delete(fontId);
  try {
    const db = await openDatabase();
    const stores = db.objectStoreNames.contains(STORE_SUMMARIES)
      ? [STORE_FONTS, STORE_PCM, STORE_SUMMARIES]
      : [STORE_FONTS, STORE_PCM];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore(STORE_FONTS).delete(fontId);
    tx.objectStore(STORE_PCM).delete(fontId);
    if (db.objectStoreNames.contains(STORE_SUMMARIES)) {
      tx.objectStore(STORE_SUMMARIES).delete(fontId);
    }
    await idbTransactionDone(tx);
  } catch {
    // Ignore IDB deletion errors if unavailable
  }
}

export function resolvePresetFromRecord(record: StoredSoundFontRecord, preferredKey?: string): SF2Preset | null {
  const key = pickDefaultPresetKey(record.compiled.presets, preferredKey);
  return record.compiled.presets.find((p) => p.key === key) ?? null;
}

export function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export interface LoadedSoundFontData {
  record: StoredSoundFontRecord;
  smplSource: BinarySliceSource;
  sm24Source?: BinarySliceSource;
}

let builtInCache: LoadedSoundFontData | null = null;
let builtInLoadPromise: Promise<LoadedSoundFontData> | null = null;

export function getBuiltInSoundFontSummaryCached(): StoredSoundFontSummary | null {
  return builtInCache ? toSummary(builtInCache.record) : null;
}

/**
 * Fetches and parses the bundled MS Basic.sf3 SoundFont once per session.
 * Keeps the raw Blob sliced into smpl/sm24 so individual GM presets hydrate on demand.
 */
export async function loadBuiltInSoundFont(
  onProgress?: (message: string) => void,
): Promise<LoadedSoundFontData> {
  if (builtInCache) return builtInCache;
  if (builtInLoadPromise) return builtInLoadPromise;

  builtInLoadPromise = (async () => {
    const url = getBuiltInSoundFontUrl();
    onProgress?.(`Downloading ${BUILTIN_SOUNDFONT_NAME}...`);
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to load built-in SoundFont (HTTP ${response.status})`);
    }
    const blob = await response.blob();
    onProgress?.(`Parsing ${BUILTIN_SOUNDFONT_NAME}...`);
    const compiled = await parseSF2FromBlob(blob, BUILTIN_SOUNDFONT_NAME);
    const smplBlob = blob.slice(compiled.smplOffset, compiled.smplOffset + compiled.smplLength);
    const sm24Blob = compiled.has24BitSamples && compiled.sm24Offset !== undefined && compiled.sm24Length
      ? blob.slice(compiled.sm24Offset, compiled.sm24Offset + compiled.sm24Length)
      : undefined;

    const record: StoredSoundFontRecord = {
      id: BUILTIN_SOUNDFONT_ID,
      name: BUILTIN_SOUNDFONT_NAME,
      fileName: BUILTIN_SOUNDFONT_FILE,
      fileSize: blob.size,
      smplLength: compiled.smplLength,
      addedAt: 0,
      presets: summarizePresets(compiled),
      has24BitSamples: compiled.has24BitSamples,
      parserVersion: compiled.parserVersion,
      isBuiltIn: true,
      compiled,
    };

    const data: LoadedSoundFontData = {
      record,
      smplSource: createBlobSource(smplBlob),
      sm24Source: sm24Blob ? createBlobSource(sm24Blob) : undefined,
    };
    builtInCache = data;
    return data;
  })().catch((err) => {
    builtInLoadPromise = null;
    throw err;
  });

  return builtInLoadPromise;
}

/**
 * Loads either the built-in MS Basic.sf3 SoundFont or a user-uploaded custom
 * SoundFont from IndexedDB (falling back to built-in if the custom one is missing).
 */
export async function loadSoundFontById(
  fontId: string,
  onProgress?: (message: string) => void,
): Promise<LoadedSoundFontData> {
  if (!fontId || fontId === BUILTIN_SOUNDFONT_ID) {
    return loadBuiltInSoundFont(onProgress);
  }
  const custom = await loadStoredSoundFont(fontId);
  if (custom) return custom;
  return loadBuiltInSoundFont(onProgress);
}
