import type { Api } from '../api'

const FLUSH_BYTES = 32000 // ~1 s of 16 kHz s16le mono

/**
 * Streams microphone PCM to the server about once per second, so the server already holds
 * nearly all audio if the phone app is killed mid-recording (the server recovers such recordings).
 * Chunks that fail to upload are kept in memory and retried; they are not persisted on the phone.
 */
export class ChunkUploader {
  private seq = 0
  private buf: Uint8Array[] = []
  private bufBytes = 0
  private pending = new Map<number, Uint8Array>()
  private chain: Promise<void> = Promise.resolve()
  bytes = 0
  lastAudioAt = 0

  constructor(private api: Api, readonly recordingId: string, private sleep = (ms: number) => new Promise(r => setTimeout(r, ms))) {}

  push(pcm: Uint8Array) {
    // Keep sample alignment (2 bytes per sample).
    const data = pcm.length % 2 ? pcm.subarray(0, pcm.length - 1) : pcm
    this.buf.push(data)
    this.bufBytes += data.length
    this.bytes += data.length
    this.lastAudioAt = Date.now()
    if (this.bufBytes >= FLUSH_BYTES) this.flush()
  }

  private flush() {
    if (!this.bufBytes) return
    const out = new Uint8Array(this.bufBytes)
    let o = 0
    for (const b of this.buf) { out.set(b, o); o += b.length }
    this.buf = []
    this.bufBytes = 0
    const seq = this.seq++
    this.pending.set(seq, out)
    this.chain = this.chain.then(() => this.send(seq, 3))
  }

  private async send(seq: number, attempts: number) {
    const data = this.pending.get(seq)
    if (!data) return
    for (let i = 0; i < attempts; i++) {
      try {
        await this.api.uploadChunk(this.recordingId, seq, data)
        this.pending.delete(seq)
        return
      } catch {
        await this.sleep(400 * 2 ** i)
      }
    }
  }

  get unsentChunks() { return this.pending.size }

  /** Flush everything and retry anything that failed. Resolves true when the server has all audio. */
  async drain(): Promise<boolean> {
    this.flush()
    await this.chain
    for (const seq of [...this.pending.keys()]) await this.send(seq, 4)
    return this.pending.size === 0
  }
}
