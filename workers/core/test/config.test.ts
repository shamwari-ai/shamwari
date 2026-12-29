// How the queue is connected. A queue takes one consumer, so a second one in the repository fails a deploy.
import { describe, expect, it } from 'vitest';
import gatewayFile from '../../../gateway/wrangler.jsonc?raw';
import coreFile from '../wrangler.jsonc?raw';

// The files are JSON with whole-line comments and trailing commas.
const read = (text: string) => JSON.parse(text.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'));
const core = read(coreFile);
const gateway = read(gatewayFile);

describe('the queue', () => {
  it('is written by the gateway and read by Core alone', () => {
    expect(core.queues.consumers).toHaveLength(1);
    expect(core.queues.consumers[0].queue).toBe(gateway.queues.producers[0].queue);
    expect(gateway.queues.consumers).toBeUndefined();
  });

  it('parks what keeps failing', () => {
    expect(core.queues.consumers[0].dead_letter_queue).toBe('shamwari-sink-dlq');
  });
});

describe('the Worker', () => {
  it('has no way in and holds no key', () => {
    expect([core.workers_dev, core.preview_urls]).toEqual([false, false]);
    for (const key of ['routes', 'route', 'secrets_store_secrets', 'vars']) expect(core).not.toHaveProperty(key);
  });

  it('reaches the Servers API under its own name', () => {
    expect(core.services).toEqual([{ binding: 'SERVERS_API', service: 'nyuchi-servers-api-edge', props: { caller: 'shamwari-core' } }]);
  });
});
