// Display names are not identities. Keep exact values, revealing IDs only when
// identical human labels need disambiguation in the same picker.
/** @param {{id: string, label: string}[]} entries */
export function readableChoices(entries) {
  const counts = new Map();
  for (const entry of entries) counts.set(entry.label, (counts.get(entry.label) ?? 0) + 1);
  return entries.map(({ id, label }) => ({ value: id,
    label: counts.get(label) > 1 ? `${label} · ${id}` : label }));
}
