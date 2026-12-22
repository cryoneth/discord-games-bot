/** Forgiving comparison of typed names, shared by the guessing games. */

/** Lower case, no accents, punctuation or extra spaces: "Pelé" → "pele", "Spider-Man" → "spider man". */
export function normalizeName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(the|dr|sir|saint|st) /, '');
}

/** Edit distance where swapping two neighbouring letters ("Einstien") counts as one typo. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const row = d[i]!;
      row[j] = Math.min(d[i - 1]![j]! + 1, row[j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, d[i - 2]![j - 2]! + 1);
    }
  return d[a.length]![b.length]!;
}

/** Typos forgiven: none for short names, one from 5 letters, two from 10. */
const tolerance = (len: number) => (len >= 10 ? 2 : len >= 5 ? 1 : 0);

export type Verdict = 'right' | 'close' | 'wrong';

/** Compares a guess with every accepted (already normalized) answer. */
export function matchAnswer(guess: string, answers: readonly string[]): Verdict {
  const g = normalizeName(guess);
  if (answers.includes(g)) return 'right';
  if (g.length < 2) return 'wrong';
  let close = false;
  for (const answer of answers) {
    const d = Math.min(editDistance(g, answer), editDistance(g.replace(/ /g, ''), answer.replace(/ /g, '')));
    if (d <= tolerance(answer.length)) return 'right';
    if (answer.length >= 5 && d <= tolerance(answer.length) + 2) close = true;
  }
  return close ? 'close' : 'wrong';
}

/** The shape of the name: "Albert Einstein" → "A _ _ _ _ _   E _ _ _ _ _ _ _". */
export function maskName(name: string): string {
  return name
    .split(' ')
    .map((word) => {
      const chars = [...word];
      const isLetter = (ch: string | undefined) => ch !== undefined && /\p{L}|\p{N}/u.test(ch);
      // Keep punctuation and the first letter of each part ("Pac-Man" → "P _ _ - M _ _").
      return chars.map((ch, i) => (!isLetter(ch) || !isLetter(chars[i - 1]) ? ch : '_')).join(' ');
    })
    .join('   ');
}
