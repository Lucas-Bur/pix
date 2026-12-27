# Guide

- Search: [results](#results), [similar places](#find-similar-places), [several projects](#search-several-projects), [aliases](#aliases)
- Set up: [indexed files](#indexed-files), [parsers](#parsers), [PDF files](#pdf-files), [settings](#settings), [MCP server](#mcp-server)
- Maintain: [index and status](#index-and-status), [check the setup](#check-the-setup), [stored data](#stored-data), [query log](#query-log)
- Models: [llama.cpp setup](./llama-cpp.md)

`pix <command> --help` lists the options of a command with their defaults.

## Results

`pix query` returns each file once: its best chunk, followed by the line ranges of up to three further matches (`config.yaml:139-167, also 12-30`). `--top` counts files. `--no-group` ranks chunks individually, for example to get the text of several matches in one file.

A match that is only a part of a function, class, or similar declaration also names it with its lines: `src/parser.ts:30-60 in parse (12-90)`. In JSON this is `"within": { "name": "parse", "startLine": 12, "endLine": 90 }`. If a match covers parts of two methods, pix names their class. This works for the languages that pix [splits along functions and classes](#indexed-files).

`--only-path` (`--include`) and `--ignore-path` filter by path pattern. `--no-content` leaves out the source text, and `--context-lines` adds lines around it.

A match in a PDF has a page instead of lines, see [PDF files](#pdf-files).

With `--json`, `root` names the project that the paths belong to, and `otherRanges` lists the further matches. Errors go to stdout as well, with exit code 1 and a stable `code`:

```json
{
  "error": true,
  "code": "CONFIG_VALIDATION_ERROR",
  "message": "Invalid .pix/config.json. embedder.model: Expected string"
}
```

### Path weights

Test files repeat the words of the code they test and can rank above it. pix therefore ranks them a little lower, unless the query itself is about tests, for example "where is the parser tested". This command switches it off:

```bash
pix config --lower-tests off
```

It covers common test folders and file names of the languages with a [parser](#parsers), and of C#, PHP, Ruby, Swift, and others. `pix config` asks for it as well. Projects that saved their settings before this became the default keep the saved value. `--lower-tests on` changes it.

If your tests have other names, add patterns for this project. This also switches the lower rank on, and it replaces the patterns saved before:

```bash
pix config --test-path "*.servertest.ts" --test-path fixtures/
```

`--lower-tests off` keeps these patterns for the next time. `pix config show` lists them.

The settings are in `testFiles` in `.pix/config.json`. Test files get the weight 0.9, which is multiplied with their score. For other paths and weights, use `pathWeights` in the same file. Every file stays in the results:

```json
{
  "pathWeights": [{ "paths": ["docs/archive/", "*.generated.*"], "weight": 0.8 }]
}
```

In the [benchmark](../benchmarks/BASELINE.md#coverage-open-scores-and-lower-test-files), the right file came first more often with this setting. An answer that is only in a test can move down if the query does not mention tests.

- `paths` takes the same patterns as `--ignore-path`, but upper and lower case differ, so `*Test.*` does not match `latest.ts`.
- `weight` is above 0 and at most 1. To leave files out, use `--ignore-path`.
- If several entries match a file, the last one decides. A later entry with the weight 1 exempts files, for example `src/test/resources/`. A file without a match has the weight 1.
- `pathWeights` is applied after `testFiles`, so its entries can exempt test files or give them another weight.
- Changes apply to the next query, without a new index.

An enabled reranker orders its candidates by its own score. The weights only decide which files become candidates. When several projects are searched, each one uses its own weights.

## Find similar places

`pix similar` starts from code that you already have. Use it before you change something that may exist more than once, or to see whether the project already solves the same problem elsewhere:

```console
$ pix similar src/lib/parsing/rust.ts --top 3
●  Similar to src/lib/parsing/rust.ts:1-14
●  Same structure, names and values can differ (3 of 11, more with --top)
│  src/lib/parsing/java.ts:4-14 in javaMapKind (3-14)  100 % equal
│  src/lib/parsing/typescript.ts:25-38 in typescriptMapKind (17-38)  100 % equal
│  src/lib/parsing/c.ts:8-17 in cMapKind (3-19)  99 % equal
●  Similar meaning
│  src/lib/parsing/rust.test.ts:1-29  (score: 0.70)
│  src/domain/identifier.test.ts:1-22  (score: 0.65)
│  src/lib/parsing/typescript.test.ts:1-37  (score: 0.59)
```

The place is a file of the current project, relative to the current directory:

| Place            | Searched                                                             |
| ---------------- | -------------------------------------------------------------------- |
| `src/a.ts:40-72` | these lines                                                          |
| `src/a.ts:40`    | the smallest function, class, or similar declaration around the line |
| `src/a.ts`       | the whole file                                                       |

A PDF has no lines, so it is always searched as a whole. As a result it shows the [page](#pdf-files), in JSON as `page`.

The two lists answer different questions, so their numbers cannot be compared:

- **Same structure** lists copies, also with other names, values, comments, and formatting. The percentage says how much of the structure is equal, and places below 60 % are left out. This works for every programming language, also without a parser. It needs about 25 names, operators, and brackets, because shorter code looks alike everywhere. Imports do not count. Documents and data files have no structure to compare.
- **Similar meaning** lists places about the same topic, which can look quite different. The score depends on the embedding model. The list always has results, so the last ones can be unrelated.

`--top` sets the number of places in each list. `--ignore-path` and `--only-path` filter the results like in `pix query`. The command refreshes the index first and searches only the current project. The exit code is 0 also when nothing was found.

With `--json`, the lists are `copies` and `related`:

```json
{
  "root": "/code/app",
  "place": { "file": "src/a.ts", "startLine": 40, "endLine": 72 },
  "copies": [{ "file": "src/b.ts", "startLine": 12, "endLine": 44, "score": 0.93 }],
  "copyCount": 1,
  "related": [{ "file": "docs/a.md", "startLine": 1, "endLine": 20, "score": 0.61 }]
}
```

It also has `indexRefresh` like a query. `within` names the declaration that a place is or belongs to. `copyCount` counts all copies, also those beyond `--top`. If no copies were searched, `copiesSkipped` is `not-code` or `too-short`.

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

- files above 1 MiB, see `maxFileBytes` in `.pix/config.json`. For PDF files the limit is 100 MiB.
- PDF files, until their [parser](#pdf-files) is installed
- files that contain a private key or an access token of AWS, GitHub, GitLab, or Slack. `pix index` names them. The patterns are in `secretPatterns`. After changing them, run `pix reset` and `pix index`.
- symbolic links. Use `--root` to search a directory elsewhere.
- files without an extension, unless their first line starts with `#!`
- file types that pix does not know, for example images. `pix status` lists them.

Pix splits code along functions and classes if the [parser](#parsers) of its language is installed, and Markdown at its headings. It splits all other text files along lines.

In Vue and Svelte components, pix reads the `<script>` elements like TypeScript files: it finds their functions and imports and splits them along functions. A component that fits into one chunk stays whole. In a longer one, each script, the `<template>`, and the `<style>` start a new chunk if they have to be split, and templates and styles are split along lines. Scripts in other languages, for example `lang="coffee"` or `type="application/json"`, count as text.

Pix also compares each query with the path and the first 1,500 characters of a file. In TypeScript, JavaScript, Vue, Svelte, Python, and Rust with an installed parser, a file is found as well by the names under which other files of the project import it. This includes `~/` and `@/` for the `src` directory and the packages of a workspace.

`pix index --ignore-path PATTERN` and `--skip-extension EXTENSION` leave out more for one run.

## Parsers

`pix parser` opens a menu. It installs the checked parsers and removes the others. Agents and scripts use the subcommands, which all accept `--json`:

```bash
pix parser list
pix parser add typescript python
pix parser remove python
```

| Name         | Languages                                                                         |
| ------------ | --------------------------------------------------------------------------------- |
| `typescript` | TypeScript and JavaScript, with JSX, and the scripts in Vue and Svelte components |
| `python`     | Python                                                                            |
| `rust`       | Rust                                                                              |
| `java`       | Java                                                                              |
| `kotlin`     | Kotlin                                                                            |
| `go`         | Go                                                                                |
| `c`          | C files. Headers need `cpp`, because C and C++ share the extension                |
| `cpp`        | C++, and the headers of C and C++                                                 |
| `pdf`        | No language, but the text of [PDF files](#pdf-files)                              |

Parsers are installed once for all projects, from registry.npmjs.org. `pix index` and `pix status` name the parsers that indexed files are missing. With `--json`, `pix index` lists them as `missingParsers`, and a query has a `ParsersMissing` warning when a language first needs a parser. After an installation, the next query splits the affected files again. If pix crashes while it loads a damaged parser, for example after an incomplete copy, run `pix parser remove NAME` and then `add`. After a removal, indexed files stay as they are until they change.

## PDF files

Pix can search the text of PDF files, for example a specification next to the code. This needs the PDF parser, which takes 35 MB and is installed once for all projects:

```bash
pix parser add pdf
```

The next query reads the PDF files of the project. A result names the page, followed by the pages of further matches:

```console
$ pix query "integer division by zero" --top 1 --no-content
#1  docs/riscv.pdf page 84, also 85, 65, 33 (score: 0.949)
```

Pages count from 1 at the start of the file, as in the page field of a PDF viewer. The numbers printed on the pages can differ. `--context-lines` stays on the page.

With `--json` and over MCP, results and their `otherRanges` have an additional `page`. The lines are those of the extracted text and do not exist in the PDF:

```json
{
  "rank": 1,
  "score": 0.949,
  "file": "docs/riscv.pdf",
  "page": 84,
  "startLine": 2395,
  "endLine": 2417,
  "otherRanges": [{ "page": 85, "startLine": 2419, "endLine": 2432 }]
}
```

Pix does not search these PDF files. `pix index` and `pix status` name them with the reason, and the exit code stays 0:

- PDF files that need a password
- PDF files without text, such as scans. Pix does not recognize text in images. If only some pages are scanned, the others are searchable.
- damaged files
- files that take more than a minute for 50 pages or more than 2 GB of memory. This can also happen on a busy machine, so `pix index` tries them again each time. A query does not, because it would have to wait.
- files above 100 MiB. A higher `maxFileBytes` raises this limit too.

Pix tries the other files again when they change, or after `pix reset`. Lines that repeat at the top or bottom of the pages are left out.

Reading takes about 5 ms per page. Computing the embeddings takes much longer, but only once: 2,134 pages took 160 seconds with an NVIDIA GPU, and 51 pages 13 seconds on a CPU. To leave PDF files out, add `".pdf"` to `skipExtensions` in `.pix/config.json`, or single paths to `ignoredPaths`.

The index in `.pix` stores the text of the PDF files. Pix removes it when a PDF is deleted, changed, or contains a [secret](#indexed-files), and with `pix reset`. A linked worktree can have a copy of the main checkout's index, which keeps the old text until `pix reset` runs in that worktree. A token that a PDF wraps over two lines is not recognized as a secret.

The parser is [LiteParse](https://github.com/run-llama/liteparse) under the Apache 2.0 license. Its package also contains PDFium, Tesseract, Leptonica, FreeType, and other libraries under their own licenses. The parser runs in a process of its own and does not use the network. On Linux it needs glibc 2.30, on macOS version 13, and on Windows the [Visual C++ runtime](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist).

## Settings

Each project has its settings in `.pix/config.json`. The first query creates the file with the defaults, so you only need to change what does not fit. `pix config` opens a menu for the most common settings, and scripts use its flags:

```bash
pix config --model qwen3-embedding-0.6b
pix config --reranker on
pix config --lower-tests off
pix config show
```

`pix config show` prints all settings, including defaults that the file leaves out. The other settings are changed in the file. If a setting has a wrong type or value, searching fails and names it, and so does `pix doctor`.

| Setting            | Default        | Meaning                                                                                                             |
| ------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------- |
| `embedder`         | `f2llm-v2-80m` | Embedding model, its batch size, and its server, see [models](./llama-cpp.md#project-settings-and-model-presets)    |
| `sparseEmbedder`   | batch size 8   | Batch size and `device` (`auto` or `cpu`) of the model for related terms                                            |
| `reranker`         | off            | Second model that reorders the best results, see [reranker](./llama-cpp.md#optional-reranker)                       |
| `ignoredPaths`     | build folders  | Files to leave out, with the patterns of `.gitignore`                                                               |
| `skipExtensions`   | none           | File types to leave out, for example `[".csv"]`                                                                     |
| `ignoreGitignore`  | `false`        | With `true`, pix also indexes what Git ignores                                                                      |
| `maxFileBytes`     | 1 MiB          | Larger files are left out. PDF files have a limit of 100 MiB, unless this is higher                                 |
| `secretPatterns`   | access tokens  | Regular expressions. A file with a match is left out, see [indexed files](#indexed-files)                           |
| `testFiles`        | on             | Rank test files lower, see [path weights](#path-weights)                                                            |
| `pathWeights`      | none           | Rank other files lower, see [path weights](#path-weights)                                                           |
| `chunkTokens`      | model limit    | Maximum size of a chunk in tokens                                                                                   |
| `overlapLines`     | 10             | Lines that neighboring chunks share in files without a parser                                                       |
| `chunkConcurrency` | 8              | Files that pix reads and splits at the same time                                                                    |
| `vectorSearch`     | `exact`        | `mode` can be `turboquant` for a faster, approximate search, or `auto` to use it above `turboQuantThreshold` chunks |

Changes apply to the next query. A new `embedder.model` or `chunkTokens` builds the index again, which can take minutes. `secretPatterns` need `pix reset` first, because pix does not read unchanged files again. A running MCP server needs a restart after a change of `embedder`.

## Index and status

Pix keeps its index fresh by itself, because `pix query` first reads new and changed files. Three commands are for the exceptions:

- `pix index` does the same without a search. Run it after cloning a large project, so that the first query does not have to wait. `--ignore-path`, `--skip-extension`, and `--only-path` limit one run.
- `pix status` shows what is in the index: files, chunks, the model and its device, the time of the last refresh, and which files were left out and why. `pix status --json` lists all of them under `diagnostics`.
- `pix reset` deletes the index of the project. Settings and aliases stay. The next query builds it again and takes the embeddings of known text from the shared cache.

`pix bench` measures how many chunks per second this machine embeds with different batch sizes. `pix bench --apply` saves the fastest ones as `batchSize`. This can speed up the first index of large projects.

## Check the setup

`pix doctor` checks everything that pix needs in the current project. Run it after the installation, when a query fails, or when results are worse than expected:

```text
$ pix doctor
■  problem · Index: .pix/index.db is damaged: file is not a database
│  Next: Delete .pix/index.db, then run pix index
▲  warning · Parsers: Pix splits these files along lines, because their parser is not installed or does not load: 2 typescript
│  Next: pix parser add typescript
│  In order:
│  Installation: Node.js 26.15.1, and the native modules load
│  Settings: .pix/config.json is valid
│  Project directory: Pix can write its index to .pix
│  ...
■  Problems: 1, warnings: 1
```

Each check has one of three states:

- `ok`: nothing to do. This includes everything that the next query does by itself, such as downloading a missing model or updating an index of an older pix version.
- `warning`: pix works, but not as well as it could, for example without a parser. `Next` says what to do.
- `problem`: a query fails, crashes, or cannot start. `Next` says what to do.

The exit code is 1 if there is a problem, and 0 otherwise, also with warnings.

`pix doctor` only looks. It downloads nothing, starts no model, and creates no index, settings, or log. It also works in a directory without an index, and with invalid settings. Then it checks everything that does not depend on them.

`pix status` answers another question: what is in the index of this project. It shows the number of chunks and files, the size, the devices, and every file that was left out. It does not look at anything outside the index except the parsers.

| `id`                | Checks                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `runtime`           | The Node.js version, and whether the native modules of pix load on this system                                                  |
| `settings`          | `.pix/config.json`, in a linked worktree also that of the main checkout                                                         |
| `aliases`           | `.pix/aliases.json` and the saved roots. Only with saved aliases or an invalid file                                             |
| `project-directory` | Whether pix can write the index                                                                                                 |
| `index`             | Whether the index is intact and fits the settings and this pix version, and when it was last refreshed                          |
| `skipped-files`     | Files left out because of their size, a secret, or missing read access. Only if there are any                                   |
| `parsers`           | The parsers that files of this project need, and whether the PDF parser reads a small PDF                                       |
| `llama-server`      | The llama.cpp that pix uses, by running `llama-server --version`                                                                |
| `dense-model`       | The SHA-256 of the model file, or whether [your own server](./llama-cpp.md#project-settings-and-model-presets) offers the model |
| `sparse-model`      | The SHA-256 of the model files                                                                                                  |
| `reranker`          | The same for the reranker. With your own server, whether it answers. Only if the reranker is on                                 |
| `model-directory`   | Whether pix can write there                                                                                                     |
| `embedding-cache`   | Whether the file is intact                                                                                                      |
| `user-directories`  | Whether pix can write the directories for parsers, the cache, the project list, and the query log                               |
| `local-connections` | Whether pix reaches a server on 127.0.0.1, which a [proxy](./llama-cpp.md#proxies-and-certificates) can prevent                 |

In the home directory or the root of a drive, the four checks from `project-directory` to `parsers` are left out, because pix does not index them.

With `--json`, `pix doctor` prints one object. `ok` is false if there is a problem, and `next` is missing for the state `ok`. The values of `id` and `state` stay the same between versions, the texts can change:

```json
{
  "ok": true,
  "version": "1.6.0",
  "root": "/home/me/project",
  "checks": [
    {
      "id": "parsers",
      "state": "warning",
      "message": "Pix splits these files along lines, because their parser is not installed or does not load: 2 typescript",
      "next": "pix parser add typescript"
    }
  ]
}
```

This lists only what needs attention:

```bash
pix doctor --json | jq '.checks[] | select(.state != "ok")'
```

If a file is in the way of `.pix`, or your user has no access to it, only `project-directory` reports that, and the checks that need its files are left out. The same applies to the cache and `user-directories`.

Limits:

- It does not check an index while another process writes it or after an interrupted write. Then `index` is a warning and says so.
- It does not test the network, so a blocked download shows up only with the next query.
- It does not run your models. A server of your own can still have the wrong pooling mode or dimensions.
- On Windows, it cannot see that access rules of a directory forbid writing.

## Stored data

| Data            | Linux and macOS                | Windows                              | Setting               |
| --------------- | ------------------------------ | ------------------------------------ | --------------------- |
| Settings, index | `.pix/`, ignored by Git        | the same                             |                       |
| Models          | `~/.cache/pix/models`          | `%LOCALAPPDATA%\pix\models`          | `PIX_MODEL_DIR`       |
| Parsers         | `~/.cache/pix/parsers`         | `%LOCALAPPDATA%\pix\parsers`         | `PIX_PARSER_DIR`      |
| Embedding cache | `~/.cache/pix/embeddings-1.db` | `%LOCALAPPDATA%\pix\embeddings-1.db` | `PIX_EMBEDDING_CACHE` |
| Query log       | `~/.cache/pix/queries`         | `%LOCALAPPDATA%\pix\queries`         | `PIX_QUERY_LOG`       |

The index also contains the text of PDF files. All projects share the models, the parsers, and the cache. The cache holds up to about 1 GiB of hashes, vectors, and line numbers, no source text. `PIX_EMBEDDING_CACHE=off` turns it off, and `pix cache clear` empties it.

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
- The server logs every query like `pix query`, see [Query log](#query-log).
- Restart the server after changing the Dense model. Reranker settings apply to the next query.

### Query log

`pix query` and `pix mcp` write each query to a file per day in `~/.cache/pix/queries`, one JSON object per line. `client` is `cli` or `mcp`. The object also has the arguments, the duration, and the files found with their lines and scores, or the error. Only searches of a single project have the score of each ranking. A query that takes its text from an alias has just the name of the alias. The log contains no source text, stays on this machine, and is deleted after 30 days. `PIX_QUERY_LOG=off` turns it off, and a path moves it.

This lists the questions of all days with the first file found:

```bash
jq -r '[.time, .request.query // .request.alias, .results[0].file // .error] | @tsv' ~/.cache/pix/queries/*.jsonl
```
