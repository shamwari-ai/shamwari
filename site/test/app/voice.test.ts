import { describe, expect, it } from 'vitest';
import { voiceLevel, wav } from '../../src/chat/voice';

describe('voice recording', () => {
  it('shows quiet dots and only raises bars from actual measured amplitude', () => {
    expect(voiceLevel(new Float32Array(512))).toBe(0);
    expect(voiceLevel(new Float32Array(512).fill(0.001))).toBe(0);
    const quiet = voiceLevel(new Float32Array(512).fill(0.025));
    const louder = voiceLevel(new Float32Array(512).fill(0.125));
    expect(quiet).toBeGreaterThan(0);
    expect(louder).toBeGreaterThan(quiet);
    expect(voiceLevel(new Float32Array(512).fill(1))).toBe(1);
  });
  it('encodes an independent canonical 16 kHz mono PCM16 WAV from a 48 kHz capture', async () => {
    const samples = Float32Array.from({ length: 48000 }, (_, i) => i < 24000 ? 0.5 : -0.5);
    const blob = wav(samples, 48_000);
    expect(blob.type).toBe('audio/wav');
    const data = await blob.arrayBuffer();
    const dv = new DataView(data);
    const bytes = new Uint8Array(data);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.slice(8, 16))).toBe('WAVEfmt ');
    expect(dv.getUint16(20, true)).toBe(1);
    expect(dv.getUint16(22, true)).toBe(1);
    expect(dv.getUint32(24, true)).toBe(16_000);
    expect(dv.getUint16(34, true)).toBe(16);
    expect(dv.getUint32(40, true)).toBe(32_000);
    expect(dv.getInt16(44, true)).toBe(16383);
    expect(dv.getInt16(44 + 8000 * 2, true)).toBe(-16384);
    expect(data.byteLength).toBe(32044);
  });
});
