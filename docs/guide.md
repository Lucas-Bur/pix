# Guide

## Results

`pix query` returns each file once: its best chunk, followed by the line ranges of up to three further matches (`config.yaml:139-167, also 12-30`). `--top` counts files. `--no-group` ranks chunks individually, for example to get the text of several matches in one file.

`--only-path` (`--include`) and `--ignore-path` filter by path pattern. `--no-content` leaves out the source text, and `--context-lines` adds lines around it.

With `--json`, `root` names the project that the paths belong to, and `otherRanges` lists the further matches. Errors go to stdout as well, with exit code 1 and a stable `code`:

```json
{
  "error": true,
  "code": "CONFIG_VALIDATION_ERROR",
  "message": "Invalid .pix/config.json. embedder.model: Expected string"
}
```

## Projects

Pix works from any subdirectory. It uses the closest directory with a `.pix` folder inside the Git checkout. `pix init` creates a separate project in the current directory. Pix does not index the home directory or the root of a drive unless `pix init` was run there.

`-C DIRECTORY` runs a command in another directory, and `--project NAME` in a project that was indexed before. `pix project list` shows the names.

A linked Git worktree starts from the settings, aliases, and index of the main checkout and stores only the chunks that differ. Inside it, a project name of the same repository means the project in that worktree. Use a path to reach the main checkout.

### Search several projects

Repeat `--root` with directories or names. Each result then names its own `root`:

```bash
pix query "release process" --root notes --root ../api --include "*.md"
```

`'DIRECTORY/*'`, in quotes, stands for all Git repositories in a directory. A directory inside a larger project limits the search to it. All projects need the same embedding model.

When Git ignores directories that contain repositories of their own, pix names them, in JSON as `excludedRepositories`. Search them with `--root`.

## Aliases

An alias saves query options, with or without a search text:

```bash
pix alias add backend --root repos/service --root repos/api
pix query "address types" --alias backend
```

The options of the alias `default` apply to every query of the project, also over MCP. An option of the query itself replaces the saved one, so `--root .` searches only the current project. Saving an alias again replaces it completely.

## Indexed files

Pix follows `.gitignore` and leaves out:

- files above 1 MiB, see `maxFileBytes` in `.pix/config.json`
- files that contain a private key or an access token of AWS, GitHub, GitLab, or Slack. `pix index` names them. The patterns are in `secretPatterns`. After changing them, run `pix reset` and `pix index`.
- symbolic links. Use `--root` to search a directory elsewhere.
- files without an extension, unless their first line starts with `#!`
- file types that pix does not know, for example images. `pix status` lists them.

Pix splits TypeScript, JavaScript, Python, Rust, Java, Kotlin, and Go along functions and classes, and Markdown at its headings. It splits all other text files along lines.

`pix index --ignore-path PATTERN` and `--skip-extension EXTENSION` leave out more for one run.

## Stored data

| Data            | Linux and macOS                | Windows                              | Setting               |
| --------------- | ------------------------------ | ------------------------------------ | --------------------- |
| Settings, index | `.pix/`, ignored by Git        | the same                             |                       |
| Models          | `~/.cache/pix/models`          | `%LOCALAPPDATA%\pix\models`          | `PIX_MODEL_DIR`       |
| Embedding cache | `~/.cache/pix/embeddings-1.db` | `%LOCALAPPDATA%\pix\embeddings-1.db` | `PIX_EMBEDDING_CACHE` |

All projects share the models and the cache. The cache holds up to about 1 GiB of hashes, vectors, and line numbers, no source text. `PIX_EMBEDDING_CACHE=off` turns it off, and `pix cache clear` empties it.

The first command that needs a model starts a [background process](./llama-cpp.md#background-model-server) that keeps it loaded for ten minutes after its last use.

## MCP server

`pix mcp` runs over stdio. Start it in the project root, or with `pix mcp -C <project>`. It has two tools: `query` searches, and `project_list` names the projects that `query` accepts as `roots`. Everything else is done with the CLI.

| Client         | Config file                                                |
| -------------- | ---------------------------------------------------------- |
| Claude Desktop | `claude_desktop_config.json`                               |
| Cursor         | `.cursor/mcp.json`                                         |
| Windsurf       | `~/.codeium/windsurf/mcp_config.json`                      |
| Cline          | `~/.cline/mcp_settings.json`                               |
| VS Code        | `.vscode/mcp.json`, with `servers` instead of `mcpServers` |

OpenCode uses another layout in `~/.config/opencode/config.json`:

```json
{
  "mcp": {
    "pix": { "type": "local", "command": ["pix", "mcp"], "enabled": true }
  }
}
```

- If a client on Windows cannot start npm commands, use `"command": "cmd"` with `"args": ["/c", "pix", "mcp"]`.
- If pix is a dev dependency, use `"command": "npx"` with `"args": ["pix", "mcp"]`.
- A query returns at most 20,000 characters of source text and names the number of results it left out. To change the limit, save `--max-characters` in an alias. In the alias `default` it also limits `pix query`, and saving that alias again needs all its other options too, because it replaces them.
- If the first query runs into a timeout, repeat it or run `pix index` once. Finished work is kept.
- If `.pix/config.json` is invalid, the query returns the reason. Fix the file and repeat the query.
- Restart the server after changing the Dense model. Reranker settings apply to the next query.
