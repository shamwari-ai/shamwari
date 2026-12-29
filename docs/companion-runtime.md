# Companion runtime and memory

Refs #451.

The platform routes an authenticated ecosystem user to a dedicated Durable Object under shared Worker code. The user's default Shamwari sandbox keeps the existing Factory object identity. An authorized project resolves to a distinct object scoped by account and project. A project has one sandbox context in Shamwari, without a second picker. Each object can coordinate its own container through the existing Factory binding.

Use Durable Object SQLite storage for sandbox-local execution state and for authoritative scoped memory where the existing consent and data-sovereignty rules permit server storage. Keep default and project memory in their own objects. Desktop or mobile clients must not choose a Durable Object name directly. Obtain the project from an authorized project lookup before routing, including on retries and reopens.

Workers KV is optional for cacheable non-sensitive, derived values. Keep authoritative memory, authorization, and erasure decisions out of KV. Cache expiry never substitutes for enforcing deletion at the origin. No memory is copied from the default sandbox into a project automatically.

- [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/)
- [Workers KV consistency](https://developers.cloudflare.com/kv/concepts/how-kv-works/)
- [Existing Factory container and bindings](../factory/wrangler.jsonc)

This first change defines the object identity and preserves the current default route. Before enabling project routing, connect the authorized project lookup, persistence and deletion contract, and test sandbox isolation with live bindings. It provisions no production resources and enables no new cloud memory.
