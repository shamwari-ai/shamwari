import { describe, expect, it } from 'vitest';
import {
  SSE_DONE,
  chatChunk,
  completionJsonToSse,
  parseUpstreamDelta,
  sseData,
  sseDataLines,
  sseEvent,
  takeSseEvents,
} from '../src/sse';

describe('SSE framing', () => {
  it('writes data events and the [DONE] sentinel with a blank line between them', () => {
    expect(sseData({ ok: true })).toBe('data: {"ok":true}\n\n');
    expect(SSE_DONE).toBe('data: [DONE]\n\n');
    expect(sseEvent('response.created', { type: 'response.created' })).toBe(
      'event: response.created\ndata: {"type":"response.created"}\n\n',
    );
  });

  it('splits a buffer on blank lines and keeps a partial event', () => {
    const { events, rest } = takeSseEvents('data: one\n\ndata: two\n\ndata: thr');
    expect(events).toEqual(['data: one', 'data: two']);
    expect(rest).toBe('data: thr');
    expect(sseDataLines('event: x\ndata: hello')).toBe('hello');
  });

  it('reads OpenAI deltas, Workers AI tokens, and [DONE]', () => {
    expect(parseUpstreamDelta('[DONE]')).toBe('done');
    expect(parseUpstreamDelta(JSON.stringify({ choices: [{ delta: { content: 'Hi' } }] }))).toMatchObject({ text: 'Hi' });
    expect(parseUpstreamDelta(JSON.stringify({ response: 'yo' }))).toMatchObject({ text: 'yo' });
    expect(parseUpstreamDelta('not json')).toBeNull();
  });

  it('reads streamed tool-call deltas', () => {
    const calls = [{ index: 0, id: 'call_1', function: { name: 'write_file', arguments: '{' } }];
    expect(parseUpstreamDelta(JSON.stringify({ choices: [{ delta: { tool_calls: calls } }] }))).toMatchObject({
      text: '',
      toolCalls: calls,
    });
  });

  it('turns a finished JSON completion into role, content, finish and [DONE]', () => {
    const sse = completionJsonToSse({
      id: 'abc',
      model: 'shamwari-economy',
      choices: [{ message: { content: 'Hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      shamwari: { scope: 'platform' },
    });
    expect(sse.startsWith('data: ')).toBe(true);
    expect(sse).toContain('"content":"Hello"');
    expect(sse).toContain('"shamwari":{"scope":"platform"}');
    expect(sse.endsWith(SSE_DONE)).toBe(true);
    expect(chatChunk('abc', 'm', 1, { content: 'x' }, null).object).toBe('chat.completion.chunk');
  });
});
