// Presentation helpers. Tag assignments remain product data; these choices are
// a projection of existing values, not an organization vocabulary or migration.
export const MAX_TAGS = 30;
export const MAX_TAG_LENGTH = 80;
export const TAG_CHOICE_LIMIT = 24;

/** @param {readonly string[]} available @param {readonly string[]} selected */
export function tagChoices(available, selected = []) {
  return [...new Set([...available, ...selected])];
}

/**
 * Bound rendered suggestions, while retaining an honest match count.
 * Matching may ignore case; returned values and selection identity never do.
 * @param {readonly string[]} choices
 * @param {readonly string[]} selected
 * @param {string} query
 */
export function matchingTagChoices(choices, selected, query = '') {
  const chosen = new Set(selected);
  const needle = query.toLowerCase();
  /** @type {string[]} */
  const visible = [];
  let total = 0;
  for (const tag of choices) {
    if (chosen.has(tag) || !tag.toLowerCase().includes(needle)) continue;
    total++;
    if (visible.length < TAG_CHOICE_LIMIT) visible.push(tag);
  }
  return { visible, total };
}

/** @typedef {{tags: string[], error: string | null}} TagSelectionResult */

/**
 * Toggle one exact legacy value. Removing a repeated value removes its explicit
 * occurrences; unrelated duplicates, whitespace and commas remain untouched.
 * @param {readonly string[]} selected
 * @param {string} tag
 * @returns {TagSelectionResult}
 */
export function toggleTagChoice(selected, tag) {
  if (selected.includes(tag)) {
    return { tags: selected.filter(value => value !== tag), error: null };
  }
  if (selected.length >= MAX_TAGS) {
    return { tags: [...selected], error: 'Choose at most 30 tags.' };
  }
  if (tag.length > MAX_TAG_LENGTH) {
    return { tags: [...selected], error: 'Tags must be no longer than 80 characters.' };
  }
  return { tags: [...selected, tag], error: null };
}

/**
 * Only newly typed values are trimmed. Never split on commas or normalize the
 * existing selection, whose valid legacy values can include empty strings.
 * @param {readonly string[]} selected
 * @param {string} draft
 * @returns {TagSelectionResult}
 */
export function addCustomTag(selected, draft) {
  const tag = draft.trim();
  if (!tag) return { tags: [...selected], error: 'Enter a tag name.' };
  if (tag.length > MAX_TAG_LENGTH) {
    return { tags: [...selected], error: 'Tags must be no longer than 80 characters.' };
  }
  if (selected.includes(tag)) return { tags: [...selected], error: null };
  return toggleTagChoice(selected, tag);
}
