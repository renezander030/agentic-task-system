import { createHash } from 'node:crypto';

const endings = {
  LF: text => text.replace(/\r\n/g, '\n'),
  CRLF: text => text.replace(/\r\n/g, '\n').replaceAll('\n', '\r\n'),
  mixed: text => text.replace(/\r\n/g, '\n').split('\n').map((line, i) => line + (i % 2 ? '\r' : '')).join('\n'),
};

// The pre-0.23 marker contains only a path and date. The first 0.23 digest
// format hashes the raw input, which lets the table exercise existing notes.
function oldDigest(entry) {
  const content = [entry.type, entry.title, entry.body, entry.description, entry.tags, entry.generatedBy, entry.sessionId, entry.agent, entry.staleAfter];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16);
}

export function memoryTransportRows(api) {
  const rows = [];
  for (const marker of ['legacy', 'digest', 'canonical']) for (const date of ['dated', 'undated'])
    for (const stored of Object.keys(endings)) for (const page of Object.keys(endings))
      for (const whitespace of ['exact', 'trimmed-lines', 'trimmed-note'])
        for (const context of ['one', 'several', 'human-section'])
          for (const change of ['unchanged', 'changed', 'shortened', 'A-B-A']) {
            const base = { path: 'notes/storage.md', type: 'Decision', title: 'Storage', body: 'Use a local file.  \n\nKeep a backup.\t\n', tags: ['storage'], ...(date === 'dated' ? { generatedAt: '2027-01-01' } : {}) };
            const original = { ...base, body: endings[stored](base.body) };
            const other = { ...base, path: 'notes/other.md', title: 'Other', body: 'Another entry.' };
            let notes = api.entriesToNote(context === 'several' ? [original, other] : [original]);
            // Construct a historical marker independently of the current implementation.
            const old = `<!-- ai-memory:${original.path}@${original.generatedAt || 'undated'}${marker === 'digest' ? '#' + oldDigest(original) : ''} -->`;
            if (marker !== 'canonical') notes = notes.replace(api.aiMemoryMarker(original), () => old);
            let current = base.body;
            if (change === 'changed') current = 'Use a database.\n\nKeep a backup.';
            if (change === 'shortened') current = 'Use a local file.';
            if (change === 'A-B-A') notes += '\n\n' + api.entriesToNote([{ ...base, body: 'Use a database.' }]);
            if (context === 'human-section') notes += '\n\n## Personal notes\nKeep this text exactly.';
            notes = endings[stored](notes);
            if (whitespace === 'trimmed-lines') notes = notes.replace(/[ \t]+(?=\r?$)/gm, '');
            if (whitespace === 'trimmed-note') notes = notes.trimEnd();
            const entry = { ...base, body: endings[page](current) };
            const additions = api.newAiMemoryEntries([entry], notes);
            const expected = change === 'unchanged' && !(marker !== 'canonical' && context === 'human-section') ? 0 : 1;
            // A successful append becomes the latest version and must be idempotent.
            const after = notes + (additions.length ? '\n\n' + api.entriesToNote(additions) : '');
            const repeat = api.newAiMemoryEntries([entry], after).length;
            rows.push({ marker, date, stored, page, whitespace, context, change, expected, actual: additions.length, repeat });
          }
  return rows;
}
