// Offline rendering to a WAV file: the same synth (synthWorklet.ts) and the same per-draw
// pitches and amplitudes as live playback (engine.ts), rendered by an OfflineAudioContext
// as fast as the machine allows. Output is mono (the synth's two outputs are identical),
// 16-bit PCM at 44.1 kHz, with the same fade in and out as live playback.
import { clampOverlap, drawBatch, type EngineData, type EngineSettings } from './engine'
import { bandCenterHz, NUM_CHANNELS } from './pitch'
import type { SynthPreload } from './synthWorklet'
import synthUrl from './synthWorklet.ts?worker&url'

const SAMPLE_RATE = 44100
const LEAD = 0.05     // s before the first draw (as in live playback)
const FADE_TC = 0.02  // s, time constant of the fades (as in live playback)
const TAIL = 0.15     // s after the fade-out starts

// Render play-order entries (draw indices, or REST) to a WAV file.
export async function renderWav(entries: number[], data: EngineData, s: EngineSettings): Promise<Blob> {
  const overlap = clampOverlap(s.overlap)
  const dur = 1 / Math.max(1, s.rate)
  const lastFreq = [...Array(NUM_CHANNELS).keys()].map(bandCenterHz)
  const { freqs, amps } = drawBatch(entries, data, s, overlap, lastFreq)
  const times = Float64Array.from(entries, (_, i) => LEAD + i * dur)
  // Live playback stops once the last draw has sounded for its full hold time.
  const end = LEAD + entries.length * dur + overlap * dur

  const ctx = new OfflineAudioContext(1, Math.ceil((end + TAIL) * SAMPLE_RATE), SAMPLE_RATE)
  await ctx.audioWorklet.addModule(synthUrl)
  const preload: SynthPreload = {
    overlap, muted: s.muted,
    batch: { type: 'draws', times, freqs, amps, holdTime: overlap * dur },
  }
  const synth = new AudioWorkletNode(ctx, 'sonify-synth', {
    numberOfInputs: 0, outputChannelCount: [1], processorOptions: { preload },
  })
  const out = ctx.createGain()
  out.gain.setValueAtTime(0, 0)
  out.gain.setTargetAtTime(1, LEAD, FADE_TC)
  out.gain.setTargetAtTime(0, end, FADE_TC)
  synth.connect(out).connect(ctx.destination)
  const buffer = await ctx.startRendering()
  return encodeWav(buffer.getChannelData(0), SAMPLE_RATE)
}

// Mono 16-bit PCM WAV.
function encodeWav(x: Float32Array, rate: number): Blob {
  const bytes = 2 * x.length
  const buf = new ArrayBuffer(44 + bytes), v = new DataView(buf)
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)) }
  str(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); str(8, 'WAVE')
  str(12, 'fmt '); v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)          // PCM
  v.setUint16(22, 1, true)          // mono
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)   // bytes per second
  v.setUint16(32, 2, true)          // bytes per frame
  v.setUint16(34, 16, true)         // bits per sample
  str(36, 'data'); v.setUint32(40, bytes, true)
  for (let i = 0; i < x.length; i++) v.setInt16(44 + 2 * i, Math.round(Math.max(-1, Math.min(1, x[i])) * 32767), true)
  return new Blob([buf], { type: 'audio/wav' })
}
