# System llama.cpp for pix code retrieval

## Use a local llama-server

Choose a preset in `pix config`, or save it from a script. `pix index` builds the index with the
selected model, including after switching presets. The first run fetches the pinned GGUF if needed.

```bash
pix config --model f2llm-v2-80m
pix index
pix bench --batch-size 1 --batch-size 4 --batch-size 16
```

Pix starts each server on a free loopback port. The [background model server](#background-model-server) keeps it
running between commands. Pix looks for `llama-server` on PATH first. Without one, it downloads the official b13559 release once into the
model directory, checks its SHA-256, and picks the build for the machine:

| Platform               | Build                                                  | Download |
| ---------------------- | ------------------------------------------------------ | -------: |
| Linux x64, arm64       | CUDA 13 with its libraries, if `nvidia-smi` reports it |   650 MB |
| Linux x64, arm64       | Vulkan, otherwise                                      |    30 MB |
| macOS on Apple silicon | Metal                                                  |    17 MB |
| Windows x64, arm64     | Vulkan, or CPU without a Vulkan driver                 |    30 MB |

Each build falls back to the CPU when it finds no usable GPU. `pix status` shows the active device. The Linux
builds need glibc 2.34 and `libgomp1`. The CUDA build needs only the NVIDIA driver, also under WSL2. After
adding a GPU driver, delete the `llama-b13559-*` directory so that pix chooses again. llama.cpp
publishes no build for Intel Macs. Run `brew install llama.cpp` there, which may compile it from source, so that
`llama-server` is on PATH.

llama.cpp is MIT-licensed. The CUDA libraries in its release fall under the NVIDIA CUDA Toolkit EULA.

The model directory is `~/.cache/pix/models`, or `%LOCALAPPDATA%\pix\models` on Windows. All projects of a
user share it. `PIX_MODEL_DIR` selects another one.

For manual operation with the downloaded files on Windows, run one of these commands. Keep
the chosen server running and pass its origin explicitly:

```powershell
$models = "$env:LOCALAPPDATA\pix\models"
& $models\llama-b13559-vulkan\llama-server.exe -m $models\f2llm-v2-80m-mrad-q8_0.gguf --alias f2llm-v2-80m --host 127.0.0.1 --port 8080 --embeddings --pooling last --parallel 1 -c 2048 -b 2048 -ub 2048 -ngl 99
& $models\llama-b13559-vulkan\llama-server.exe -m $models\bekko-embedding-v1-a25m-Q8_0.gguf --alias bekko-a25m --host 127.0.0.1 --port 8080 --embeddings --pooling mean --parallel 1 -c 2048 -b 2048 -ub 2048 -ngl 99
& $models\llama-b13559-vulkan\llama-server.exe -m $models\qwen3-embedding-0.6b-q8_0.gguf --alias qwen3-embedding-0.6b --host 127.0.0.1 --port 8080 --embeddings --pooling last --parallel 1 -c 2048 -b 2048 -ub 2048 -ngl 99
pix config --model f2llm-v2-80m --server-url http://127.0.0.1:8080
```

In the source checkout, use `vp run build` then `vp exec node dist/index.mjs` in place of
`pix`. The `-m` argument selects the GGUF weights, while `--alias` names the model exposed by
the API. Match both to the preset. To return to a pix-managed server, select the preset again
without `--server-url`.

### Proxies and certificates

Pix downloads from `github.com` and `huggingface.co`, and parsers from `registry.npmjs.org`. Node.js, which runs pix, ignores the proxy of the system
by default. Set these variables in the environment of pix or its MCP host. They need Node.js 22.21 or 24:

```bash
export HTTPS_PROXY=http://proxy.example.com:8080
export NO_PROXY=127.0.0.1,localhost
export NODE_USE_ENV_PROXY=1
```

`NO_PROXY` keeps requests to the local model servers off the proxy. If the network replaces TLS certificates,
set `NODE_USE_SYSTEM_CA=1` to trust the certificates of the operating system, or name the certificate file in
`NODE_EXTRA_CA_CERTS`. Run `pix server stop` after changing any of them.

Without network access, copy the model directory from a machine that has run `pix index` with the same
operating system and processor type. The same works for the [parser directory](./guide.md#stored-data).

### Environment variables

| Variable                                        | Meaning                                                                                            |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `PIX_MODEL_DIR`                                 | Directory for models and llama.cpp                                                                 |
| `PIX_KEEP_ALIVE`                                | Minutes until an unused model is unloaded, see [background model server](#background-model-server) |
| `LLAMA_ARG_THREADS`                             | [CPU threads](#cpu-threads) of the model servers                                                   |
| `HTTPS_PROXY`, `NO_PROXY`, `NODE_USE_ENV_PROXY` | [Proxy](#proxies-and-certificates) for downloads                                                   |
| `NODE_USE_SYSTEM_CA`, `NODE_EXTRA_CA_CERTS`     | [Certificates](#proxies-and-certificates) for downloads                                            |

`PIX_PARSER_DIR`, `PIX_EMBEDDING_CACHE`, `PIX_QUERY_LOG`, and `XDG_CACHE_HOME` select where pix [stores data](./guide.md#stored-data).

### Background model server

The first pix process that needs a managed model starts `pix server run` in the background. This process owns
the llama-server processes, one per model, and all CLI and MCP processes of the user share them. A query on a
project with 810 chunks took 0.5 s instead of 2.0 s, or 0.9 s instead of 2.7 s with the reranker.

A model stays loaded while a pix process uses it and for ten minutes afterwards. The background process ends
about 20 seconds after its last model. F2LLM took 0.3 GB of GPU memory, and all three models together 1.3 GB.

- `pix server status` lists the loaded models and how many pix processes use them.
- `pix server stop` unloads everything. MCP servers start it again with their next query.
- `PIX_KEEP_ALIVE` sets the minutes until an unused model is unloaded. With `0`, every pix process
  starts its own servers and stops them at its end, which suits CI.

The background process takes its environment, such as `PIX_KEEP_ALIVE`, `PATH`, and `LLAMA_ARG_*`, from the command that started
it. Run `pix server stop` after changing them. Each pix version uses its own process. Its address and
a random access token are in `server-<version>.json` in the model directory, readable only by the user. It
listens on 127.0.0.1. If it cannot start, pix runs the models itself.

### Project settings and model presets

F2LLM is the default. It uses Q8_0, 320 dimensions and a default batch size of four. Other choices are Bekko a25m,
Qwen3 Embedding 0.6B, and Jina v2 Code. The guide helps to [choose a model](./guide.md#choose-a-model). For these four, a config needs only `embedder.model`. Pix fills in the rest.
`pix config --json` reports whether each server is managed by pix or external.

| Alias                  | File in the model directory         | Server pooling |
| ---------------------- | ----------------------------------- | -------------- |
| `f2llm-v2-80m`         | `f2llm-v2-80m-mrad-q8_0.gguf`       | `last`         |
| `bekko-a25m`           | `bekko-embedding-v1-a25m-Q8_0.gguf` | `mean`         |
| `qwen3-embedding-0.6b` | `qwen3-embedding-0.6b-q8_0.gguf`    | `last`         |
| `jina-v2-code`         | `jina-code-q8_0.gguf`               | `mean`         |

`queryPrefix` is the model's task instruction for search queries. Pix prepends it during query
embedding and counts its tokens against the input limit. Document chunks are embedded as source
text. F2LLM and Qwen presets set a code-search instruction. Bekko, Jina and a custom configuration
with an omitted prefix embed queries without a Pix instruction.

For a custom GGUF, set the following fields in the project's `embedder` object. This example shows
the values that the F2LLM menu preset already writes:

```json
{
  "model": "f2llm-v2-80m",
  "batchSize": 4,
  "llamaServer": {
    "managed": false,
    "url": "http://127.0.0.1:8080",
    "artifact": "F2LLM-v2-80M.Q8_0.gguf:last:v1",
    "dimensions": 320,
    "maxInputTokens": 1024,
    "queryPrefix": "Instruct: Given a question, retrieve code that can help answer the question.\nQuery: "
  }
}
```

Use the model's pooling mode and output dimensions. For Jina v2 Base Code these are `mean` and
`768`, and the query prefix can be omitted. Set the token
limit at or below both the server's sequence context and physical microbatch, including extra
tokens added by its tokenizer. Select the execution device on the server command line.

The `artifact` value identifies the exact GGUF and pooling settings. Update it when either changes.
Pix uses the artifact identity, model and dimensions to separate document vector caches.
Changing only the query prefix keeps cached document vectors. CLI and MCP use the same
`.pix/config.json` relative to the project working directory. A running MCP server needs a
[restart after changes in `embedder`](./guide.md#when-changes-apply). `pix bench` leaves server startup
out of its timings. The first index build downloads the pinned tokenizer and IDF table of the Sparse queries.
`pix index` reports elapsed time for Dense startup, scan and chunk preparation, and
embedding plus persistence.

[F2LLM GGUF used in the smoke test](https://huggingface.co/mradermacher/F2LLM-v2-80M-GGUF/tree/main),
[F2LLM model card and query instructions](https://huggingface.co/codefuse-ai/F2LLM-v2-80M)

### Sparse encoder

The learned Sparse channel runs on a second pix-owned llama-server and works with every Dense model.
The first `pix index` downloads the 91 MB checkpoint of
[OpenSearch v2 Mini](https://huggingface.co/opensearch-project/opensearch-neural-sparse-encoding-doc-v2-mini)
(Apache-2.0), converts it to GGUF in under a second, and encodes all chunks again. Both files stay in
the model directory. Set `sparseEmbedder.device` to `cpu` to keep the
model off the GPU.

Indexing the fd repository (329 chunks) with F2LLM on an NVIDIA GPU spent 7 to 10 seconds in the Sparse
encoder, compared with 43 seconds on ONNX Runtime with CUDA, which older versions used. Retrieval quality was the same within the
confidence intervals. [ADR 0024](./adr/0024-sparse-on-llama-cpp.md) has the measurements.

### CPU threads

Pix starts its servers with half of the available hardware threads. With one thread per core, indexing
on the CPU took two to five times as long while another program was busy. Set `LLAMA_ARG_THREADS` to choose another count.

### Optional reranker

Reranking is off by default. `pix config --reranker on` switches it on and starts the BGE Reranker v2 M3 on the first
query that has a shortlist to rerank. Pix fuses the retrieval channels, applies path filters and [path weights](./guide.md#path-weights),
reranks up to 20 candidates, then applies the requested result limit. `pix config --rerank-candidates` changes that number, from 1 to 100. This works
with every Dense model. To use your own rank-pooling server instead:

```powershell
$models = "$env:LOCALAPPDATA\pix\models"
& $models\llama-b13559-vulkan\llama-server.exe -m $models\bge-reranker-v2-m3-Q4_K_M.gguf --host 127.0.0.1 --port 8091 --reranking --pooling rank --parallel 1 -c 2048 -b 2048 -ub 2048
pix config --reranker-url http://127.0.0.1:8091
```

`pix config --reranker off` switches it off and keeps the URL and the number of candidates. The menu has the same choice.
In the [latest measurement](../benchmarks/BASELINE.md#whole-repositories-with-the-built-cli), the right file came first less often with the reranker than without it.
Results keep their [`score`](./guide.md#scores), gain a `rerankScore`, and use the reranked order. Metadata-only output can
still send shortlist text to the local reranking server. CLI and MCP pick up this toggle on the
next query, without rebuilding the index. [Reranking results](../benchmarks/code-retrieval-staged-quality.md)

See the [llama.cpp benchmark report](../benchmarks/llama-cpp-embedding-research.md) for measurements and model comparisons.
