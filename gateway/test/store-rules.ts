// What the live database requires of the records the gateway saves, copied from its own
// validators on 2026-12-29. A record that breaks one is refused, and so ends in the
// dead-letter queue: until these were checked, every usage and health record did.

type Rule = 'string' | 'int' | 'date' | readonly string[];

const RULES: Record<string, Record<string, Rule>> = {
  usageEvents: {
    _schemaVersion: ['v3.1'],
    apiKeyId: 'string',
    ownerEntityId: 'string',
    endpoint: 'string',
    billingPeriod: 'string',
    requestCount: 'int',
    responseStatus: 'int',
    createdAt: 'date',
  },
  serviceHealth: {
    _schemaVersion: ['v3.1'],
    serviceKey: 'string',
    status: ['healthy', 'degraded', 'outage', 'unknown'],
    lastCheckedAt: 'date',
    updatedAt: 'date',
  },
};

/** The Servers API turns these from RFC 3339 text into dates; any other field stays text. */
const DATES = ['createdAt', 'lastCheckedAt', 'lastMessageAt', 'updatedAt'];

const ok = (field: string, value: unknown, rule: Rule): boolean => {
  if (rule === 'string') return typeof value === 'string';
  if (rule === 'int') return Number.isInteger(value);
  if (rule === 'date') return DATES.includes(field) && typeof value === 'string' && !Number.isNaN(Date.parse(value));
  return typeof value === 'string' && rule.includes(value);
};

/** The fields of a record that the live database would refuse it for. */
export function refusedFields(collection: string, doc: Record<string, unknown>): string[] {
  const rules = RULES[collection];
  if (!rules) throw new Error(`no recorded rule for ${collection}`);
  return Object.entries(rules)
    .filter(([field, rule]) => !ok(field, doc[field], rule))
    .map(([field]) => field);
}
