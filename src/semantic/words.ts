/**
 * Small text helpers for recognised words: repeats, overlaps and corrected guesses.
 */

/** Same words, ignoring case, spacing and punctuation. */
export const normal = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const LITTLE = new Set('the and are was were but for not you she her his him has had have its this that they them with from there then what who when where will would can could very some also just see sees saw look looks want wants one two three'.split(' '));

/** Words that can be pictured (three letters or more, not "the", "with", "see", "two"…). */
const contentWords = (s: string) => normal(s).split(' ').filter((w) => w.length > 2 && !LITTLE.has(w));

/** Something to picture yet? Not just "I", "it is" or "I see two". */
export const drawable = (s: string) => contentWords(s).length > 0;

/**
 * Removes stuttering: a run of two or more words said again right away ("I see a tower.
 * I see a tower." -> "I see a tower."), or one word three times or more ("go go go" -> "go").
 * A word said twice stays ("bye bye", "very very").
 */
export function collapseRepeats(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const key = words.map(normal);
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.floor((words.length - i) / 2); n >= 1; n--) {
      const again = (from: number) => {
        for (let k = 0; k < n; k++) if (!key[i + k] || key[i + k] !== key[from + k]) return false;
        return true;
      };
      let times = 1;
      while (again(i + times * n)) times++;
      if (times < (n === 1 ? 3 : 2)) continue;
      // Keep the last copy: it has the closing punctuation.
      words.splice(i, (times - 1) * n);
      key.splice(i, (times - 1) * n);
      break;
    }
  }
  return words.join(' ');
}

/** Drops the start of `next` where it only repeats the end of `before` (two words or more). */
export function trimOverlap(before: string, next: string): string {
  const a = normal(before).split(' ').filter(Boolean);
  const words = next.trim().split(/\s+/).filter(Boolean);
  const b = words.map(normal);
  for (let n = Math.min(a.length, b.length); n >= 2; n--) {
    if (b.slice(0, n).every((w, i) => w === a[a.length - n + i])) return words.slice(n).join(' ');
  }
  return words.join(' ');
}

/** Is `words` the same as `sentence`, or the start of it? (A sentence being recognised a second time.) */
export function startsSame(sentence: string, words: string): boolean {
  return `${normal(sentence)} `.startsWith(`${normal(words)} `);
}

/** The words two updates in a row agree on, from the start (a first guess that changes at once is left out). */
export function agreedStart(before: string, now: string): string {
  const a = before.split(/\s+/).map(normal);
  const words = now.split(/\s+/).filter(Boolean);
  let n = 0;
  while (n < words.length && a[n] === normal(words[n])) n++;
  return words.slice(0, n).join(' ');
}

/**
 * Is what a picture shows still what was said? False once a guess was corrected ("two
 * flowers" -> "two towers"): a quarter or more of its words are gone.
 */
export function stillSaid(pictured: string, said: string): boolean {
  const stem = (w: string) => w.replace(/ie[sd]$/, 'y').slice(0, 5); // "bird" / "birds", "fly" / "flies"
  const now = contentWords(said).map(stem);
  const was = contentWords(pictured).map(stem);
  const gone = was.filter((w) => !now.some((x) => x.startsWith(w) || w.startsWith(x))).length;
  return gone === 0 || gone * 4 < was.length;
}
