import { placesIn, townsIn } from './places';
import type { LiveQuestion } from './types';

/** Is this question for a service, and where? Shared by every service, so a follow-up works the same for each. */

/** Whole words, in any case and beside any script. */
export const W = (body: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, 'iu');

/** "Now", "tomorrow", "this weekend", in English, Shona and Ndebele. */
export const TIME = W(
  [
    'now|today|tonight|tomorrow|this (?:week|weekend|morning|afternoon|evening)|(?:next|coming) (?:week|weekend|few days|days)|weekend',
    '(?:mon|tues|wednes|thurs|fri|satur|sun)day|outside',
    'nhasi|zvino|mangwana|manheru|masikati|svondo rino|vhiki rino',
    'lamuhla|namuhla|manje|kusasa|ntambama',
  ].join('|'),
);
const FOLLOW_UP = /^\s*(?:and|what about|how about|ok(?:ay)?|so|ko|ko ku|njalo)(?![\p{L}])/iu;
const FILLER = /^\s*(?:thanks?|thank you|thanx|ok(?:ay)?|yes|no|hi|hello|hey|cool|great|good|nice|maita|ndatenda|tatenda|ngiyabonga|hesi|sawubona|stop)(?![\p{L}])/iu;

/** Long texts are pasted work, not a question about the sky. */
const MAX_QUESTION = 300;
/** "Harare or Bulawayo?" */
const MAX_PLACES = 2;

export interface Topic {
  /** At most two. Empty when no place was named. */
  places: string[];
  /** The question that says when: this one, or the one it follows. */
  when: string;
  /** The question that says what: this one, or the one it follows. */
  subject: string;
}

/**
 * Null when the question is not for the service. `asks` decides one question on its own; `never` holds the words
 * that rule a follow-up out.
 */
export function topicOf({ question, previous }: LiveQuestion, asks: (text: string) => boolean, never: RegExp): Topic | null {
  if (question.length > MAX_QUESTION) return null;
  const mine = asks(question);
  const before = previous && previous.length <= MAX_QUESTION && asks(previous) ? previous : null;
  const subject = mine || !before ? question : before;
  const topic = (places: string[], when = question): Topic => ({ places: places.slice(0, MAX_PLACES), when, subject });
  if (mine) {
    const here = placesIn(question);
    return topic(here.length || !before ? here : placesIn(before));
  }
  if (!before || question.length > 80 || never.test(question) || FILLER.test(question)) return null;
  const earlier = placesIn(before);
  const towns = townsIn(question);
  const wordCount = question.trim().split(/\s+/).length;
  const when = TIME.test(question) ? question : before;
  // "And tomorrow?", "What about Gweru?"
  if (FOLLOW_UP.test(question) || (wordCount <= 3 && TIME.test(question))) {
    const here = placesIn(question);
    if (here.length) return topic(here, when);
    return TIME.test(question) ? topic(earlier) : null;
  }
  // The town on its own, after being asked which one.
  if (wordCount <= 4 && towns.length) return topic(towns, when);
  const name = question.replace(/[^\p{L}\s'’-]/gu, '').trim();
  return !earlier.length && wordCount <= 3 && name ? topic([name], when) : null;
}
