# @lucas-bur/pix

[![CI](https://github.com/Lucas-Bur/pix/actions/workflows/ci.yml/badge.svg)](https://github.com/Lucas-Bur/pix/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/Lucas-Bur/pix/graph/badge.svg)](https://codecov.io/gh/Lucas-Bur/pix)
[![fallow health](https://raw.githubusercontent.com/Lucas-Bur/pix/badges/health.svg)](https://github.com/Lucas-Bur/pix/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@lucas-bur/pix)](https://www.npmjs.com/package/@lucas-bur/pix)
[![npm downloads](https://img.shields.io/npm/dm/@lucas-bur/pix)](https://www.npmjs.com/package/@lucas-bur/pix)

Lightweight local semantic project indexer. Zero external services, 100% local and offline. Installs as a devDependency and provides agent-ready structured JSON output.

## Quick Start

Requires Node.js 22.19 or later.

```bash
npm install --save-dev @lucas-bur/pix
npx pix index
npx pix query "authentication middleware"
```

After `npm install --global @lucas-bur/pix`, the command is just `pix`, as in the rest of this document.

`pix index` creates the project settings on first use. Pix keeps its generated data out of Git
with `.pix/.gitignore`. Run `pix config` to choose another embedding model or enable reranking.

New projects run both embedding models on llama.cpp. Pix starts and stops the servers itself. It uses
`llama-server` on PATH or downloads the official build for Linux, macOS on Apple silicon, or Windows,
including CUDA libraries for NVIDIA GPUs on Linux. See the
[local model presets and manual server commands](./docs/llama-cpp.md#use-a-local-llama-server).

The first command that needs a model also starts a background process. It keeps the models loaded for all pix
processes of the user, so later commands skip the model start. A model is unloaded after ten minutes without
use, and the process ends with the last one. See
[background model server](./docs/llama-cpp.md#background-model-server).

The first index downloads both the Dense model and the pinned OpenSearch learned Sparse document model
into `~/.cache/pix/models` (`%LOCALAPPDATA%\pix\models` on Windows), where all projects share them. Set
`PIX_MODEL_DIR` to use another directory. Model files that older versions left in `.pix/` can be deleted.

Computed embeddings are stored in `~/.cache/pix/embeddings-1.db` (`%LOCALAPPDATA%\pix\embeddings-1.db` on
Windows), up to about 1 GiB. All projects share them, so a new worktree only computes chunks that no other
checkout has. The file contains hashes, vectors, and line numbers, no source text. `PIX_EMBEDDING_CACHE` selects another file,
`PIX_EMBEDDING_CACHE=off` turns the cache off, and `pix cache clear` empties it.

In a linked Git worktree, pix uses the settings and the index of the main checkout as a starting point and
stores only the chunks that differ. The shared part is in the `pix` folder of the Git directory. The first query
in a new worktree therefore takes seconds, even without a separate `pix index`.
Projects from before this default keep the models in their `.pix/config.json`. To switch one, run
`pix config --backend llama.cpp --model f2llm-v2-80m --sparse llama.cpp` and `pix index`. On machines
without a llama.cpp build, such as Intel Macs, `pix config --backend onnx --sparse onnx` runs both models
inside pix.
Later indexing and queries are local; Sparse query weighting is persisted in `.pix/index.db` and does
not run the document transformer.

## Commands

| Command                       | Description                                                                                                                                                                                            | JSON flag |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| `pix init [--model MODEL]`    | Create `.pix/config.json` and a local `.gitignore`; optionally select the model without prompting                                                                                                      | `--json`  |
| `pix config`                  | Open the project settings for Dense backend, model preset, Sparse runtime, and optional reranking after fusion                                                                                         | `--json`  |
| `pix config show`             | Show the project settings read by the CLI and MCP                                                                                                                                                      | `--json`  |
| `pix index`                   | Scan, chunk, embed, and store project files                                                                                                                                                            | `--json`  |
| `pix query "<text>" [flags]`  | Five-channel evidence-routed search with DBSF compatibility fusion (`--alias`, `--top`, `--context-lines`, `--ignore-path`, `--only-path`, `--max-characters`, `--no-group`, `--no-content`, `--root`) | `--json`  |
| `pix mcp`                     | Run the host-managed MCP stdio server                                                                                                                                                                  | —         |
| `pix server status\|stop`     | Show or stop the background process that keeps models loaded                                                                                                                                           | `--json`  |
| `pix project list\|name`      | List indexed projects, or name the current one for `--project` and `--root`                                                                                                                            | `--json`  |
| `pix alias add\|list\|remove` | Manage saved query options, see below                                                                                                                                                                  | `--json`  |
| `pix status`                  | Show index statistics                                                                                                                                                                                  | `--json`  |
| `pix reset`                   | Delete the index, in the main checkout also the copy that new worktrees start from                                                                                                                     | `--json`  |

All one-shot commands support the global `--json` flag before or after a subcommand for structured
output on stdout — ideal for piping to AI agents.
Pix works from any subdirectory of a project: it uses the closest directory with a `.pix` folder inside the Git
checkout. `pix init` creates a separate project in the current directory. In JSON output, `root` names the project
that the paths belong to. Pix does not index the home directory or the root of a drive unless `pix init` was run there.

Use the global `-C DIRECTORY` (`--cwd`) flag to run any command, including `pix mcp`, in another directory, or
`--project NAME` (`-P`) for a project that was indexed before. `pix project list` shows all names, and
`pix project name NAME` changes the name of the current project. Inside a linked worktree, a name of the same
repository means the project in that worktree. Use a path to reach the main checkout.

Repeat `--root` to search several projects together, by directory or name:

```bash
pix query "release process" --root notes --root ../api --include "*.md"
```

Save such options as an alias. Without a fixed search text, an alias holds only the options:

```bash
pix alias add backend --root repos/service --root repos/api
pix query "address types" --alias backend
```

The options of the alias `default` apply to every query of the project, in the CLI and over MCP. Quote the pattern
`DIRECTORY/*`, which stands for all Git repositories in a directory, including ones added later:

```bash
pix alias add default --root . --root 'repos/*' --top 8
```

An option of the query itself replaces the saved one, so `--root .` searches only the current project. Saving an
alias again replaces it completely. `pix alias list` shows all aliases and `pix alias remove NAME` deletes one.
Saved paths inside the Git checkout are relative to the project. Those of other repositories are absolute, so
they also work in a linked worktree. A linked worktree uses the aliases
of its main checkout until it saves its own.

Each result then names its own `root`. A directory inside a larger project limits the search to it, and path
patterns are then relative to it. A directory that the surrounding `.gitignore` excludes gets its own index
on first use. All projects need the same embedding model. `--include` is another name for `--only-path`. In
`pix query` and `pix index` it refreshes only matching files and keeps the rest of the index as it was.

Run `pix --help` or `pix <command> --help` for descriptions, accepted formats, defaults, and examples.
Files that contain a private key or a recognizable access token (AWS, GitHub, GitLab, Slack) stay out of the
index. `pix index` names them. The regular expressions are in `secretPatterns` in `.pix/config.json`. After
changing them, or after updating an index from an older version, run `pix reset` and `pix index`.
Files without an extension are indexed when their first line starts with `#!`.
When Git ignores directories that contain repositories of their own, `pix query` and `pix index` name them, and
JSON and MCP responses list them in `excludedRepositories`. Search them with `--root`.
Like Git, pix does not follow symbolic links. Use `--root` to search a directory elsewhere.
Files above 1 MiB stay out as well, because they are mostly generated data. Change `maxFileBytes` in
`.pix/config.json` to index them.
Repeat `pix index --ignore-path PATTERN` to add multiple one-shot indexing exclusions.
Repeat `--skip-extension EXTENSION`, `pix bench --device DEVICE`, `--batch-size COUNT`, or
`--sparse-batch-size COUNT` for list-valued options.
Use `pix bench --profile PROFILE --apply` to persist the recommendation for the selected benchmark
profile.
`pix query` returns each file once. A result is the best chunk of the file, followed by the line ranges of up
to three further matches (`config.yaml:139-167, also 12-30`), and `--top` counts files. JSON and MCP list the
ranges in `otherRanges`. Use `--no-group` to rank chunks individually, for example to get the text of several
matches in one file.
Channel weights are fitted to F2LLM (the default) and Qwen3 Embedding. Other Dense models use general weights.

## MCP Server

The installed `pix` executable includes a local MCP server. An MCP host starts `pix mcp` as a child
process, communicates over stdio, and stops it by closing stdin. The server uses the host's working
directory, refreshes that project's index before each query, and ends with its host. The models run in the
background model server that all pix processes share.
Set the MCP process working directory to the project root, or start `pix mcp -C <project>`, so both entry points read its
`.pix/config.json`. Use `pix config` to change those project settings and `pix config --json`
to inspect them. Restart the MCP process after Dense settings change. Reranker settings take
effect on the next search, with the current index.
The server supports all MCP versions from `2024-11-05` to `2026-07-28`. Older hosts agree on a version in the
initialization handshake, and hosts with `2026-07-28` send it with every request.

The server exposes two tools. `query` searches and returns files with line ranges, plus the source text with
`includeText`. It accepts `roots`, `top`, `onlyPath`, `ignorePath`, and the name of a saved `alias`.
`project_list` names the projects for `roots`. Everything else, such as saving aliases, changing settings, or
showing the index status, is done with the CLI. The server tells agents about it and about the aliases that
existed when it started.

The first query of a project indexes it, which can take longer than some hosts wait. Pix reports progress every
two seconds to hosts that ask for it. For other hosts, run `pix index` once before, or repeat the query: finished
work is kept.

After installing pix globally, add it to any MCP client. In Claude Code, one command does it. `--scope project`
writes a `.mcp.json` that the whole team can use:

```bash
claude mcp add --scope project pix -- pix mcp
```

Other clients read the same data from a file:

**Standard format** (`mcpServers`):

| Client         | Config file                           |
| -------------- | ------------------------------------- |
| Claude Desktop | `claude_desktop_config.json`          |
| Cursor         | `.cursor/mcp.json` (project-local)    |
| Windsurf       | `~/.codeium/windsurf/mcp_config.json` |
| Cline          | `~/.cline/mcp_settings.json`          |

```json
{
  "mcpServers": {
    "pix": {
      "command": "pix",
      "args": ["mcp"]
    }
  }
}
```

With pix as a devDependency, use `"command": "npx"` and `"args": ["pix", "mcp"]`. Some clients on Windows cannot
start npm commands directly. They need `"command": "cmd"` and `"args": ["/c", "pix", "mcp"]`.

**VS Code** calls the outer key `servers` instead of `mcpServers` and reads `.vscode/mcp.json`.

**OpenCode** uses a different key layout — `~/.config/opencode/config.json`:

```json
{
  "mcp": {
    "pix": {
      "type": "local",
      "command": ["pix", "mcp"],
      "enabled": true
    }
  }
}
```

The `query` tool searches other projects through its `roots` parameter. `project_list` returns their names and
paths.

Restart the MCP host after changing its configuration. Each workspace gets its own MCP process and uses
its own `.pix/index.db`. SQLite uses WAL mode, so keeping the MCP connection open does not
permanently lock the database against normal CLI reads.

### Instructions for coding agents

Agents that use the MCP server get these hints from it. For agents that run shell commands, add this to
`AGENTS.md` or `CLAUDE.md`:

```markdown
Use `pix query --json --no-content --top 5 "<what the code does>"` to find files when you do not know the exact
names, then read the returned line ranges. Use text search for known identifiers. The index refreshes itself.
```

## Agent-Ready Output

```bash
$ pix status --json
{"chunks":59,"files":37,"model":"f2llm-v2-80m","lastIndex":1715030400000,"totalLines":1260,"byteSize":16128}
```

Errors use the same structured format on stdout, with exit code 1. `code` is stable, and `cause` is present when
another error lies behind the message. Wrong arguments have the code `INVALID_ARGUMENTS`:

```json
{
  "error": true,
  "code": "CONFIG_VALIDATION_ERROR",
  "message": "Invalid .pix/config.json. embedder.model: Expected string"
}
```

## Architecture

pix follows hexagonal architecture (ports and adapters) with three layers:

- **Domain** (`src/domain/`) — Pure types, entities, port declarations
- **Application** (`src/application/`) — Use cases orchestrating business logic
- **Infrastructure** (`src/services/`) — Concrete adapters (filesystem, llama.cpp and ONNX models, gitignore-based scanning)

For details on local Dense inference, see the [llama.cpp setup](./docs/llama-cpp.md#use-a-local-llama-server).

See [CONTEXT.md](./CONTEXT.md) for architecture decisions and [docs/adr/](./docs/adr/) for decision records.

## Quality

- `vp check` — Format, lint, type-check
- `vp test` — Unit and integration tests
- `vp run lint:fallow` — Dead code, duplication, complexity analysis

## License

[MIT](./LICENSE)
