# @lucas-bur/pix

[![CI](https://github.com/Lucas-Bur/pix/actions/workflows/ci.yml/badge.svg)](https://github.com/Lucas-Bur/pix/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/Lucas-Bur/pix/graph/badge.svg)](https://codecov.io/gh/Lucas-Bur/pix)
[![fallow health](https://raw.githubusercontent.com/Lucas-Bur/pix/badges/health.svg)](https://github.com/Lucas-Bur/pix/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@lucas-bur/pix)](https://www.npmjs.com/package/@lucas-bur/pix)

Search code and documents by meaning, from the command line or from a coding agent over MCP. Everything runs on your machine. Pix uses the network only to download the models, llama.cpp, and parsers once.

## Quick start

Requires Node.js 22.19 or later.

1. Install pix:

   ```bash
   npm install --global @lucas-bur/pix
   ```

2. Install the parsers for your languages. The npm package contains none:

   ```bash
   pix parser
   ```

3. Search:

   ```bash
   cd your-project
   pix query "where do we refresh the login token"
   ```

`pix parser` opens a menu with the languages that pix can split along functions and classes: TypeScript and JavaScript, also in Vue and Svelte components, Python, Rust, Java, Kotlin, Go, C, and C++. Each parser takes 1 to 4 MB. Agents and scripts use `pix parser add typescript python` instead. Without a parser, pix splits the files of a language along lines. `pix parser add pdf` (35 MB) also makes the text of [PDF files](./docs/guide.md#pdf-files) searchable.

The first query downloads what is missing and indexes the project, which can take minutes. Later queries index only what changed.

If something does not work, run [`pix doctor`](./docs/guide.md#check-the-setup). It names the next step for everything that is wrong.

## Supported systems

Pix runs its models with [llama.cpp](https://github.com/ggml-org/llama.cpp). It uses `llama-server` from PATH or downloads the official build:

| System                | llama.cpp                                     | Download |
| --------------------- | --------------------------------------------- | -------: |
| Linux with NVIDIA GPU | automatic, CUDA                               |   650 MB |
| Linux                 | automatic, Vulkan or CPU                      |    30 MB |
| Windows               | automatic, Vulkan or CPU                      |    30 MB |
| macOS, Apple silicon  | automatic, Metal                              |    17 MB |
| macOS, Intel          | install it yourself: `brew install llama.cpp` |        - |

See [llama.cpp setup](./docs/llama-cpp.md) for proxies, offline machines, and other models.

## Use it with a coding agent

In Claude Code:

```bash
claude mcp add --scope project pix -- pix mcp
```

Most other MCP clients take this entry in their config file:

```json
{
  "mcpServers": {
    "pix": { "command": "pix", "args": ["mcp"] }
  }
}
```

The [MCP guide](./docs/guide.md#mcp-server) covers VS Code, OpenCode, Windows, and timeouts. For agents that use the shell instead, add this to `AGENTS.md`:

```markdown
Use `pix query --json --no-content --top 5 '<question> <keywords from the code> <guessed name>'` to find files when you
do not know the exact names, then read the returned line ranges. Use text search for known identifiers. The index
refreshes itself.
```

## Improve the results

- **Tests rank above the code they test.** New projects rank tests a little lower, unless the query is about tests. Projects with older settings need `pix config --lower-tests on` ([details](./docs/guide.md#tests-above-the-code)).
- **You search in German.** Try `pix config --model qwen3-embedding-0.6b`. The next query downloads the model (639 MB) and builds the index again, which takes longer than with the default model. In a small test, Qwen3 was better for German questions about code, and equal for German questions about German documents ([details](./docs/guide.md#choose-a-model)).
- **Code is split in the middle of functions.** Either its parser is missing, which `pix doctor` reports, or the function is longer than one chunk. In the second case, results also name the lines of the whole function.
- **The right file is not found.** Put the question, a few keywords, and a guessed name into [one query](./docs/guide.md#write-the-query).

## Commands

| Command                       | Description                                                  |
| ----------------------------- | ------------------------------------------------------------ |
| `pix query "<text>"`          | Search, after refreshing the index                           |
| `pix similar <file>:<lines>`  | Find copies of a piece of code, and related places           |
| `pix index`                   | Refresh the index without searching                          |
| `pix status`                  | Show index statistics and the devices in use                 |
| `pix doctor`                  | Check whether everything pix needs is in order               |
| `pix config`                  | Choose the model, the reranker, and the rank of test files   |
| `pix parser`                  | Choose the parsers for languages and PDF files               |
| `pix alias add\|list\|remove` | Save query options under a name                              |
| `pix project list\|name`      | List indexed projects, or name the current one               |
| `pix bench`                   | Find the fastest batch sizes for this machine                |
| `pix server status\|stop`     | Show or stop the background process that keeps models loaded |
| `pix reset`                   | Delete the index of the project                              |
| `pix cache clear`             | Delete the embeddings that all projects share                |
| `pix mcp`                     | Run the MCP server for a coding agent                        |
| `pix init`                    | Make a directory inside another project its own project      |

`pix <command> --help` lists all options. Every command except `pix mcp` accepts `--json`.

The [guide](./docs/guide.md) explains each of them with examples, and all [settings](./docs/guide.md#settings).

## How it works

Every query first refreshes the index. Pix splits new and changed files into chunks: code along functions
and classes if its parser is installed, Markdown at its headings, PDF files at their pages and headings, and other files along lines. It then stores one set of data per
search method:

```mermaid
flowchart LR
  files["New and changed files"] --> chunks["Chunks"]
  files --> imports["Imports<br/>from the syntax tree"]
  chunks --> ids["Identifiers<br/>from the syntax tree"]
  chunks --> terms["Word counts"]
  chunks --> dense["Dense vectors<br/>llama.cpp"]
  chunks --> start["Dense vector<br/>of the path and start of the file"]
  chunks --> sparse["Sparse term weights<br/>llama.cpp"]
  ids --> db[(".pix/index.db")]
  imports --> db
  terms --> db
  dense --> db
  start --> db
  sparse --> db
```

Five rankings then run on the same chunks. Each one finds something else, so pix weights their scores and
adds them up. Two more rankings compare whole files and add to the score of all their chunks:

```mermaid
flowchart LR
  query["Query"]
  query --> identity["Identity<br/>exact identifiers"]
  query --> camelcase["CamelCase<br/>parts of identifiers"]
  query --> bm25["BM25<br/>words in the text"]
  query --> dense["Dense<br/>meaning"]
  query --> sparse["Sparse<br/>related terms"]
  identity --> fusion
  camelcase --> fusion
  bm25 --> fusion
  dense --> fusion
  sparse --> fusion
  fusion["Fusion (DBSF)<br/>normalize the scores of each ranking,<br/>multiply by its weight, add up"]
  query --> names["Import names<br/>how other files call a file"]
  query --> start["Start of the file<br/>meaning"]
  names -->|"for all chunks of the file"| fusion
  start -->|"for all chunks of the file"| fusion
  fusion --> filter["Path filters<br/>and path weights"]
  filter --> rerank["Reranker, optional<br/>reorders the best 20"]
  rerank --> group["Best chunk per file,<br/>first 5 files"]
  group --> source["Load the source text<br/>of these results"]
```

Identity and Dense count most. Pix adjusts the weights to each query, for example BM25 counts more when the
index knows the words of the query ([ADR 0032](./docs/adr/0032-one-set-of-router-weights.md),
[ADR 0033](./docs/adr/0033-ranking-signals-for-whole-files.md),
[ADR 0034](./docs/adr/0034-weights-adjusted-to-the-query.md)). When a query covers several projects,
each project runs these steps on its own. Pix then fuses the scores of all results once more, so that
they are comparable. These scores only decide the order. The [similarity](./docs/guide.md#scores) that a result shows
is the one that Dense measured for its text.

## Development

`vp check`, `vp test`, and `vp run build` check a change. [CONTEXT.md](./CONTEXT.md) describes the architecture, [docs/adr](./docs/adr/) the decisions behind it.

## License

[MIT](./LICENSE)
