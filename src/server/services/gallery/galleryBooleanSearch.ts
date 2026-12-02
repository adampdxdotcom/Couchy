import type { ImageRecord } from '../../../shared/types.ts';

/**
 * Evaluates a boolean search expression (AND, OR, NOT, field:value, rating>=N, @nickname)
 * against a hydrated ImageRecord with zero database dependencies.
 */
export function matchesBooleanQuery(img: ImageRecord, rawQuery: string): boolean {
  const q = rawQuery.trim();
  if (!q) return true;

  // Support OR groups at top level
  if (/\s+OR\s+/i.test(q)) {
    const branches = q.split(/\s+OR\s+/i);
    return branches.some((b) => matchesBooleanQuery(img, b));
  }

  // Split by explicit AND or implicit space-separated clauses (keeping quoted phrases intact)
  const clauses = /\s+AND\s+/i.test(q)
    ? q.split(/\s+AND\s+/i)
    : q.match(
        /(?:NOT\s+)?[a-zA-Z_]+\s*(?::|>=|<=|>|<|=)\s*"[^"]+"|(?:NOT\s+)?[a-zA-Z_]+\s*(?::|>=|<=|>|<|=)\s*\S+|"[^"]+"|\S+/g
      ) || [q];

  for (let clause of clauses) {
    clause = clause.trim();
    if (!clause) continue;

    let negate = false;
    if (/^NOT\s+/i.test(clause)) {
      negate = true;
      clause = clause.replace(/^NOT\s+/i, '').trim();
    } else if (clause.startsWith('-')) {
      negate = true;
      clause = clause.slice(1).trim();
    }

    const matched = evaluateSinglePredicate(img, clause);
    if (negate ? matched : !matched) {
      return false;
    }
  }
  return true;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Matches a search term on punctuation/delimiter word boundaries (case-insensitive). */
function testWordMatch(text: string, term: string): boolean {
  if (!text || !term) return false;
  try {
    const re = new RegExp(
      '(^|[\\s,;:.!?\'"()\\[\\]/_-])' + escapeRegex(term) + '(?=[\\s,;:.!?\'"()\\[\\]/_-]|$)',
      'i'
    );
    return re.test(text);
  } catch {
    return text.toLowerCase().includes(term.toLowerCase());
  }
}

/** Matches a LoRA entry by filename, Couchy display name, or @nickname. */
function matchesLoraTerm(
  lora: ImageRecord['loras'][number],
  needle: string,
  isQuoted: boolean
): boolean {
  if (!needle) return false;
  if (needle.startsWith('@')) {
    const nickNeedle = needle.slice(1).trim();
    if (!nickNeedle || !lora.nickname) return false;
    return isQuoted
      ? lora.nickname.toLowerCase().includes(nickNeedle.toLowerCase())
      : testWordMatch(lora.nickname, nickNeedle);
  }
  if (isQuoted) {
    const lower = needle.toLowerCase();
    return (
      lora.loraName.toLowerCase().includes(lower) ||
      (lora.displayName || '').toLowerCase().includes(lower) ||
      (lora.nickname || '').toLowerCase().includes(lower)
    );
  }
  return (
    testWordMatch(lora.loraName, needle) ||
    testWordMatch(lora.displayName || '', needle) ||
    testWordMatch(lora.nickname || '', needle)
  );
}

/** Evaluates numeric comparisons, keyed `field:value` filters, or universal search terms. */
function evaluateSinglePredicate(img: ImageRecord, predicate: string): boolean {
  // Numeric comparison e.g. rating >= 4, steps >= 20, cfg <= 8
  const numMatch = predicate.match(/^(rating|steps|cfg|filesize)\s*(>=|<=|>|<|=)\s*([\d.]+)$/i);
  if (numMatch) {
    const field = numMatch[1].toLowerCase();
    const op = numMatch[2];
    const target = Number(numMatch[3]);
    const actual =
      field === 'rating'
        ? img.rating
        : field === 'steps'
          ? img.steps ?? -1
          : field === 'cfg'
            ? img.cfg ?? -1
            : img.fileSize;
    if (op === '>=') return actual >= target;
    if (op === '<=') return actual <= target;
    if (op === '>') return actual > target;
    if (op === '<') return actual < target;
    return actual === target;
  }

  // Field:value predicate e.g. character:"Elena", lora:detail, checkpoint:xl, tag:portrait
  const kvMatch = predicate.match(/^([a-zA-Z_]+)\s*[:=]\s*"?([^"]+)"?$/);
  if (kvMatch) {
    const key = kvMatch[1].toLowerCase();
    const val = kvMatch[2].toLowerCase().trim();
    if (key === 'character' || key === 'char') {
      return img.characters.some((c) => c.characterName.toLowerCase().includes(val));
    }
    if (key === 'lora') {
      const cleanNickVal = val.replace(/^@+/, '');
      return img.loras.some((l) => {
        if (val.startsWith('@')) {
          return Boolean(cleanNickVal && (l.nickname || '').toLowerCase().includes(cleanNickVal));
        }
        return (
          l.loraName.toLowerCase().includes(val) ||
          (l.displayName || '').toLowerCase().includes(val) ||
          (l.nickname || '').toLowerCase().includes(val)
        );
      });
    }
    if (key === 'checkpoint' || key === 'ckpt' || key === 'model') {
      return (img.checkpointName || '').toLowerCase().includes(val);
    }
    if (key === 'tag') {
      return (
        img.tags.some((t) => t.name.toLowerCase().includes(val)) ||
        (img.visualTags || []).some((vt) => vt.tag.toLowerCase().includes(val))
      );
    }
    if (key === 'visual' || key === 'vtag' || key === 'keyword') {
      return (img.visualTags || []).some((vt) => vt.tag.toLowerCase().includes(val));
    }
    if (key === 'collection') {
      return img.collections.some((c) => c.name.toLowerCase().includes(val));
    }
    if (key === 'hash') {
      return (
        img.contentHash.toLowerCase().includes(val) ||
        (img.checkpointHash || '').toLowerCase().includes(val) ||
        img.loras.some((l) => (l.loraHash || '').toLowerCase().includes(val))
      );
    }
    if (key === 'file' || key === 'filename') {
      return img.filename.toLowerCase().includes(val);
    }
    if (key === 'prompt' || key === 'pos') {
      return (img.positivePrompt || '').toLowerCase().includes(val);
    }
    if (key === 'negative' || key === 'neg') {
      return (img.negativePrompt || '').toLowerCase().includes(val);
    }
    if (key === 'notes' || key === 'note') {
      return img.notes.toLowerCase().includes(val);
    }
  }

  // Universal search scoped to prompts, tags, loras, characters, and visual keywords
  // (excludes filenames, negative prompts, hashes, and notes).
  const isQuoted = predicate.startsWith('"') && predicate.endsWith('"') && predicate.length >= 2;
  const needle = isQuoted ? predicate.slice(1, -1).trim() : predicate.trim();
  if (!needle) return true;

  // Leading @ targets LoRA @nicknames directly (plus literal @mentions in positive prompt)
  if (needle.startsWith('@')) {
    return (
      img.loras.some((l) => matchesLoraTerm(l, needle, isQuoted)) ||
      (isQuoted
        ? (img.positivePrompt || '').toLowerCase().includes(needle.toLowerCase())
        : testWordMatch(img.positivePrompt || '', needle))
    );
  }

  if (isQuoted) {
    const lower = needle.toLowerCase();
    return (
      (img.positivePrompt || '').toLowerCase().includes(lower) ||
      img.loras.some((l) => matchesLoraTerm(l, needle, true)) ||
      img.characters.some((c) => c.characterName.toLowerCase().includes(lower)) ||
      img.tags.some((t) => t.name.toLowerCase().includes(lower)) ||
      (img.visualTags || []).some(
        (vt) =>
          vt.tag.toLowerCase().includes(lower) ||
          vt.tag.toLowerCase().replace(/_/g, ' ').includes(lower)
      )
    );
  }

  // Unquoted: match whole words across positivePrompt, loras, characters, tags, and visualTags
  return (
    testWordMatch(img.positivePrompt || '', needle) ||
    img.loras.some((l) => matchesLoraTerm(l, needle, false)) ||
    img.characters.some((c) => testWordMatch(c.characterName, needle)) ||
    img.tags.some((t) => testWordMatch(t.name, needle)) ||
    (img.visualTags || []).some(
      (vt) => testWordMatch(vt.tag, needle) || testWordMatch(vt.tag.replace(/_/g, ' '), needle)
    )
  );
}
