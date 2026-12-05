/** Incremental SSE parser: feed raw bytes, receive complete events. */
export interface SseEvent {
  event?: string;
  data: string;
}

export class SseParser {
  private buf = '';
  private decoder = new TextDecoder();
  private event: string | undefined;
  private data: string[] = [];

  push(chunk: Buffer | Uint8Array): SseEvent[] {
    this.buf += this.decoder.decode(chunk, { stream: true });
    return this.drain(false);
  }

  end(): SseEvent[] {
    this.buf += this.decoder.decode();
    const out = this.drain(true);
    if (this.data.length) {
      out.push({ event: this.event, data: this.data.join('\n') });
      this.data = [];
      this.event = undefined;
    }
    return out;
  }

  private drain(final: boolean): SseEvent[] {
    const out: SseEvent[] = [];
    let idx: number;
    while ((idx = this.buf.search(/\r\n|\n|\r/)) !== -1) {
      // treat a trailing lone \r as possibly the first half of \r\n
      if (this.buf[idx] === '\r' && idx === this.buf.length - 1 && !final) break;
      const line = this.buf.slice(0, idx);
      const nlLen = this.buf[idx] === '\r' && this.buf[idx + 1] === '\n' ? 2 : 1;
      this.buf = this.buf.slice(idx + nlLen);
      if (line === '') {
        if (this.data.length) out.push({ event: this.event, data: this.data.join('\n') });
        this.data = [];
        this.event = undefined;
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'data') this.data.push(value);
      else if (field === 'event') this.event = value;
    }
    return out;
  }
}

export function sseData(obj: unknown): string {
  return `data: ${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n\n`;
}
