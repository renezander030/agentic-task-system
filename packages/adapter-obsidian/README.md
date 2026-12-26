# @reneza/ats-adapter-obsidian

An [Agentic Task System](https://github.com/renezander030/agentic-task-system) storage adapter for **Obsidian** — the folder of markdown you already keep.

**Adapter, not migration.** Point ATS at your vault and get `ats find` (ranked keyword + native vault search fused via RRF), the wiki layer (`ats get / url / links / open`), and the [MCP server](https://www.npmjs.com/package/@reneza/ats-mcp) for Claude Desktop / Cursor. No server, OAuth, vector database, or sync service is required.

## How the vault maps to the contract

| ATS concept | Obsidian |
| --- | --- |
| project | a folder containing notes (vault root = `.`) |
| task / note | a `.md` file |
| task id | the vault-relative path **without** `.md`, e.g. `Projects/Runbook` |
| `urlFor` | `obsidian://open?vault=<vault>&file=<path>` |
| tags | frontmatter `tags:` + inline `#tags` |
| title | frontmatter `title:` if set, else the filename (Obsidian convention) |

Frontmatter is parsed for `tags`, `due`, an optional `title` override, and an optional `modified` timestamp; everything else is left untouched.

## Install & point it at a vault

```bash
npm install -g @reneza/ats-cli @reneza/ats-adapter-obsidian
ats config use obsidian
export ATS_OBSIDIAN_VAULT="$HOME/Documents/MyVault"   # or write the path to ~/.config/ats/obsidian-vault
ats doctor                                            # verify resolution + retrieval
ats find "deployment runbook"
```

Optional: `ATS_OBSIDIAN_VAULT_NAME` overrides the vault name used in `obsidian://` deep links (defaults to the folder name).

## Symlinks

Notes stay inside the vault. Reading, creating or updating a note through a symlink that leads outside the vault, or whose target is missing, is refused with an error. Links whose target is inside the vault work, and the vault folder itself may be a symlink. Listing and search skip symlinks, so a linked note is reachable by its id but not listed twice.

This also holds when another program swaps a note or folder for a symlink while ATS is working: the adapter opens the note first, checks where the open file really is, and only then reads or writes that open file. A new note never replaces an existing file.

Linux reports where an open file is. macOS and Windows do not report it to Node.js, so two gaps remain there:

- If a parent folder is swapped while a note is being created, an empty file or an empty folder can be left outside the vault. The check then refuses the note and its text is not written.
- The adapter compares the open file with the file its name leads to. A program that swaps a folder back and forth several times within that one check can still get past it.

On those systems, do not give programs you distrust write access to the vault folder.

## Cross-references

`ats links` understands both Obsidian-native forms inside a note body:

- wikilinks — `[[Note]]`, `[[folder/Note]]`, `[[Note|Display]]`
- deep links — `[Display](obsidian://open?vault=…&file=…)` (what `ats url` emits)

## Verify against the contract

```bash
ATS_OBSIDIAN_VAULT=/path/to/vault ats adapter test
```

---

- **Source:** https://github.com/renezander030/agentic-task-system
- **Adapter contract:** https://github.com/renezander030/agentic-task-system/blob/main/docs/adapter-interface.md
- **License:** MIT
