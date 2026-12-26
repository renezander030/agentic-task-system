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

The adapter does not follow symlinks out of the vault. Reading or updating a note through a symlink that leads outside the vault, or whose target is missing, is refused with an error, and so is creating a note in a folder reached that way. If the title of a new note is already taken, by a note or by any link, the new note gets the next free name and nothing is replaced. Links whose target is inside the vault work, and the vault folder itself may be a symlink. Listing and search skip symlinks, so a linked note is reachable by its id but not listed twice. Hard links are not detected.

A note is checked after it is opened, so one that was swapped for a link leading outside just before that is not read or changed, except as described below.

Limits, when another program moves or swaps things while ATS is working:

- **On every system:** if a folder is moved out of the vault while a note is being created in it, an empty file or empty folder can be left at its new place. The creation is then refused.
- **On every system:** a note that is moved out of the vault after its check, alone or with its folder, is still read, and an update or the text of a new note is still written, at its new place.
- **On macOS and Windows,** and on Linux without `/proc`, Node.js cannot ask where an open file is, so the adapter compares it with the file its name leads to. A folder swapped for a link during creation can also leave an empty file or folder outside, and a program that swaps a folder back and forth within one check can get past it.

Do not give programs you distrust write access to the vault folder.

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
