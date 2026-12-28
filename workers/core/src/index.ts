import { save } from './save';
import type { Env, SinkMessage } from './types';

// No fetch handler: nothing can ask this Worker for anything.
export default {
  queue: (batch, env) => save(batch, env),
} satisfies ExportedHandler<Env, SinkMessage>;
