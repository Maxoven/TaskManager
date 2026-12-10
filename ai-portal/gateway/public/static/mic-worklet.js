// Микрофон для диктовки: звук приводим к 16 кГц, моно, 16 бит и отдаём странице кусками по четверти секунды.
// Слово «end» от страницы — отдать остаток и пустое сообщение: запись закончена.
const RATE = 16000;
const CHUNK = RATE / 4;

class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / RATE; // сколько исходных отсчётов усредняем в один
    this.pos = 0; this.sum = 0; this.count = 0;
    this.out = new Int16Array(CHUNK); this.len = 0;
    this.port.onmessage = () => { this.flush(); this.port.postMessage(null); };
  }

  flush() {
    if (this.len) this.port.postMessage(this.out.slice(0, this.len));
    this.len = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.sum += channel[i]; this.count++; this.pos++;
      if (this.pos < this.step) continue;
      this.pos -= this.step;
      this.out[this.len++] = Math.max(-1, Math.min(1, this.sum / this.count)) * 32767;
      this.sum = 0; this.count = 0;
      if (this.len === CHUNK) this.flush();
    }
    return true;
  }
}

registerProcessor('mic', Mic);
