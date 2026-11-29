// Speech-to-text. The glasses (and phone fallback) deliver PCM s16le, 16 kHz, mono in ~100 ms chunks
// (verified in Even Hub docs). We wrap it in a WAV container and send it to the configured provider.

export const SAMPLE_RATE = 16000

export function pcmToWav(pcm: Buffer, sampleRate = SAMPLE_RATE): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

export const pcmDurationMs = (bytes: number) => Math.round((bytes / 2 / SAMPLE_RATE) * 1000)

/** RMS level, 0..1. Used to detect silent recordings (e.g. mic never opened). */
export function pcmRms(pcm: Buffer): number {
  const n = Math.floor(pcm.length / 2)
  if (n === 0) return 0
  let sum = 0
  for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2) / 32768; sum += v * v }
  return Math.sqrt(sum / n)
}

export interface TranscriptionResult { text: string; provider: string }

export interface Transcriber {
  readonly name: string
  readonly available: boolean
  transcribe(pcm: Buffer, opts: { scripted?: string | null; language?: string }): Promise<TranscriptionResult>
}

export class TranscriptionUnavailableError extends Error {}

/** OpenAI-compatible /audio/transcriptions endpoint (OpenAI, Groq and others implement it). */
export class OpenAiCompatibleTranscriber implements Transcriber {
  readonly available = true
  readonly name: string
  constructor(private apiKey: string, private baseUrl: string, private model: string, private fetchImpl: typeof fetch = fetch) {
    this.name = `${new URL(baseUrl).host} ${model}`
  }
  async transcribe(pcm: Buffer, opts: { language?: string }): Promise<TranscriptionResult> {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(pcmToWav(pcm))], { type: 'audio/wav' }), 'capture.wav')
    form.append('model', this.model)
    form.append('response_format', 'json')
    if (opts.language) form.append('language', opts.language)
    const res = await this.fetchImpl(`${this.baseUrl}/audio/transcriptions`, {
      method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}` }, body: form,
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`Transcription failed: HTTP ${res.status} ${body.slice(0, 200)}`)
    }
    const json = await res.json() as { text?: string }
    return { text: (json.text ?? '').trim(), provider: this.name }
  }
}

/**
 * Demo transcriber: returns the scripted transcript attached to a demo recording.
 * Every capture it produces is labelled "scripted transcript (demo)" — it never hears audio.
 */
export class ScriptedTranscriber implements Transcriber {
  readonly name = 'scripted transcript (demo)'
  readonly available = true
  async transcribe(_pcm: Buffer, opts: { scripted?: string | null }): Promise<TranscriptionResult> {
    if (!opts.scripted) throw new TranscriptionUnavailableError('Demo mode has no transcriber for live audio. Use a scripted demo line, or configure STT_API_KEY.')
    return { text: opts.scripted, provider: this.name }
  }
}

export class UnavailableTranscriber implements Transcriber {
  readonly name = 'none'
  readonly available = false
  async transcribe(): Promise<TranscriptionResult> {
    throw new TranscriptionUnavailableError('Speech-to-text is not configured (set STT_API_KEY). Your audio is kept so you can retry.')
  }
}
