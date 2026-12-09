// ═══════════════════════════════════════════════════════════════════════════════
// The part of "keep listed words English inside a sentence" that is the same for every language. A language file
// (glossaryHindi.ts, glossaryArabic.ts) says how that language spells each word; here the English side is matched.
// A spelling is replaced only when the English wording of that same text contains the word and the word is on the list.
// Kept identical in salon_mgm_frontend/src/utils and salon_mgm_backend/src/config.
// ═══════════════════════════════════════════════════════════════════════════════
import { isActiveTerm } from "./glossary";

/** How the English text uses a word: suffix is the plural ending when it has the plural, singular whether it has the singular. */
export interface Found { suffix: string | undefined; singular: boolean }

export interface Rule {
  term: string; probe: string; inEnglish: RegExp; inText: RegExp;
  /** What a match of inText becomes; parts are its capture groups. */
  write: (matched: string, found: Found, parts: string[]) => string;
}

const endsInY = (word: string): boolean => /[^aeiou]y$/i.test(word);

export function rule(term: string, inText: RegExp, write?: Rule["write"]): Rule {
  const word = term === "Settings" ? "Setting" : term; // listed as a plural; either number reads "Settings"
  const base = endsInY(word) ? word.slice(0, -1) : word;
  const stem = base.replace(/[- ]/g, "[- ]?");
  return {
    term,
    probe: base.split(/[- ]/)[0].toLowerCase(),
    inEnglish: new RegExp(`(?<![A-Za-z])${stem}${endsInY(word) ? "(?:y|(ies))" : "(es|s)?"}(?![A-Za-z])`, "gi"),
    inText,
    write: write ?? (() => term),
  };
}

/** The word as the English text has it. isMany: the translated spelling is plainly a plural. */
export function englishWord(term: string, { suffix, singular }: Found, isMany: boolean): string {
  if (term === "Settings" || !suffix || (singular && !isMany)) return term;
  return (endsInY(term) ? term.slice(0, -1) : term) + suffix.toLowerCase();
}

export function applyRules(rules: Rule[], english: string, text: string): string {
  const source = english.replace(/\{\{[^}]*\}\}|<[^>]*>/g, " ");
  const lower = source.toLowerCase();
  let out = text.normalize("NFC");
  let changed = false;
  for (const r of rules) {
    if (!lower.includes(r.probe) || !isActiveTerm(r.term)) continue;
    const matches = [...source.matchAll(r.inEnglish)];
    if (!matches.length) continue;
    const found: Found = { singular: matches.some((m) => !m[1]), suffix: matches.find((m) => m[1])?.[1] };
    out = out.replace(r.inText, (matched: string, ...rest: unknown[]) => {
      changed = true;
      return r.write(matched, found, rest.slice(0, -2) as string[]);
    });
  }
  return changed ? out : text;
}

type Tree = { [key: string]: unknown };

/** A copy of a dictionary with `keep` applied to every text that has an English original. */
export function withEnglishWords(keep: (english: string, text: string) => string, english: Tree, dictionary: Tree): Tree {
  const out: Tree = {};
  for (const [key, value] of Object.entries(dictionary)) {
    const source = english[key];
    if (typeof value === "string") out[key] = typeof source === "string" ? keep(source, value) : value;
    else if (value && typeof value === "object") out[key] = withEnglishWords(keep, (source ?? {}) as Tree, value as Tree);
    else out[key] = value;
  }
  return out;
}
