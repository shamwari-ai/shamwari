import type { SinkMessage } from './types';

/**
 * What may be saved. The gateway stamps each record and this decides again, from the record alone, because
 * the gateway's view is the one a bug or a stale setting can get wrong. The two copies are independent on
 * purpose: do not share code with the gateway (AGENTS.md, the two rules). The Servers API checks a third time.
 */
const WRITABLE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['shamwari', new Set(['conversations', 'messages', 'groundMisses'])],
  // Never auditLog: Shamwari may save usage and service health only.
  ['platform', new Set(['usageEvents', 'serviceHealth'])],
]);
const CARRIES_PROVENANCE = new Set(['conversations', 'messages']);
const LICENCES = new Set<unknown>(['open_weight', 'restricted']);
const SCOPES = new Set<unknown>(['personal', 'community', 'platform']);

/** Why a record may not be saved, as a fixed word that is safe to log. Null when it may. */
export function refusal({ database, collection, doc }: SinkMessage): string | null {
  if (!WRITABLE.get(database)?.has(collection)) return 'not_writable';
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return 'not_a_record';
  if (!CARRIES_PROVENANCE.has(collection)) return null;

  // An unstamped record is refused, never read as something permissive.
  if (!LICENCES.has(doc.licenseClass)) return 'no_licence';
  if (!SCOPES.has(doc.scope)) return 'no_scope';
  if (typeof doc.trainingEligible !== 'boolean') return 'no_training_flag';
  if (!doc.trainingEligible) return null;

  // Only what may train Mind goes past here: not the person's own information, not a closed model's
  // answer, and not without a recorded yes. Storing is not consent.
  if (doc.scope === 'personal') return 'personal_cannot_train';
  if (doc.licenseClass !== 'open_weight') return 'closed_model_cannot_train';
  if (doc.trainingConsent !== true) return 'no_consent_to_train';
  return null;
}
