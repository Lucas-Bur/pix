# System llama.cpp for pix Dense code retrieval

## Use a local llama-server

Choose a preset in `pix config`, or save it from a script. `pix index` builds the index with the
selected model, including after switching presets. The first run fetches the pinned GGUF if needed.

```bash
pix config --backend llama.cpp --model f2llm-v2-80m
pix index
pix bench --batch-size 1 --batch-size 4 --batch-size 16
```

Pix starts a server on a free loopback port and stops it when the CLI or MCP process exits. Pix
looks for `llama-server` on PATH first. On Windows x64 it can use or fetch the portable b13559
build in `.pix`. Other platforms use a system installation. Use `Get-Command llama-server` in
PowerShell to check PATH. The downloaded build is local to pix and has its DLLs alongside the
executable.

For manual operation with the benchmark files on Windows, run one of these commands. Keep
the chosen server running and pass its origin explicitly:

```powershell
.\.pix\llama-b13559\llama-server.exe -m .\.pix\f2llm-v2-80m-mrad-q8_0.gguf --alias f2llm-v2-80m --host 127.0.0.1 --port 8080 --embeddings --pooling last --parallel 1 -c 2048 -b 2048 -ub 2048 -ngl 99
.\.pix\llama-b13559\llama-server.exe -m .\.pix\bekko-embedding-v1-a25m-Q8_0.gguf --alias bekko-a25m --host 127.0.0.1 --port 8080 --embeddings --pooling mean --parallel 1 -c 2048 -b 2048 -ub 2048 -ngl 99
.\.pix\llama-b13559\llama-server.exe -m .\.pix\qwen3-embedding-0.6b-q8_0.gguf --alias qwen3-embedding-0.6b --host 127.0.0.1 --port 8080 --embeddings --pooling last --parallel 1 -c 2048 -b 2048 -ub 2048 -ngl 99
pix config --backend llama.cpp --model f2llm-v2-80m --server-url http://127.0.0.1:8080
```

In the source checkout, use `vp run build` then `vp exec node dist/index.mjs` in place of
`pix`. The `-m` argument selects the GGUF weights, while `--alias` names the model exposed by
the API. Match both to the preset. To return to a pix-managed server, select the preset again
without `--server-url`. To switch to ONNX, choose it in the menu or use
`pix config --backend onnx --model jinaai/jina-embeddings-v2-base-code`.

### Project settings and model presets

ONNX is the project default. It uses MiniLM, automatic device detection, and the settings
from `DEFAULT_CONFIG`. Opting into llama.cpp through the menu applies an evaluated GGUF preset.
F2LLM is the first choice when switching to llama.cpp. It uses Q8_0, 320 dimensions and a default
batch size of four. Other choices are Bekko a25m, Qwen3 Embedding 0.6B, and Jina v2 Code.
`pix config --json` reports whether each server is managed by pix or external.

| Alias                  | Benchmark file in `.pix/`           | Server pooling |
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
  "dtype": "q8",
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
`768`, and the query prefix can be omitted. Match `dtype` to the weight precision. Set the token
limit at or below both the server's sequence context and physical microbatch, including extra
tokens added by its tokenizer. Select the execution device on the server command line.

The `artifact` value identifies the exact GGUF and pooling settings. Update it when either changes.
Pix uses the artifact identity, model, dimensions and dtype to separate document vector caches.
Changing only the query prefix keeps cached document vectors. CLI and MCP use the same
`.pix/config.json` relative to the project working directory. Restart a running MCP process
after a Dense settings change so it can bind the updated backend. `pix bench` tests the selected
llama.cpp server or probes ONNX devices. With llama.cpp the first-batch timing excludes server
startup and `--device` applies to Sparse. The first learned Sparse build caches the pinned IDF
file. `pix index` reports elapsed time for Dense startup, scan and chunk preparation, and
embedding plus persistence.

[F2LLM GGUF used in the smoke test](https://huggingface.co/mradermacher/F2LLM-v2-80M-GGUF/tree/main),
[F2LLM model card and query instructions](https://huggingface.co/codefuse-ai/F2LLM-v2-80M)

### Optional reranker

Reranking starts off. `pix config --reranker llama.cpp` starts the BGE Reranker v2 M3 on the first
query that has a shortlist to rerank. Pix fuses the retrieval channels, applies path filters,
reranks up to 20 candidates by default, then applies the requested result limit. This works
with either Dense backend. To use your own rank-pooling server instead:

```powershell
.\.pix\llama-b13559\llama-server.exe -m .\.pix\bge-reranker-v2-m3-Q4_K_M.gguf --host 127.0.0.1 --port 8091 --reranking --pooling rank --parallel 1 -c 2048 -b 2048 -ub 2048
pix config --reranker llama.cpp --reranker-url http://127.0.0.1:8091
```

Run `pix config --reranker off` to switch reranking off. The menu exposes the same choice.
Results keep their original fusion scores and use the reranked order. Metadata-only output can
still send shortlist text to the local reranking server. CLI and MCP pick up this toggle on the
next query, without rebuilding the index. The LateOn ONNX experiment uses a separate benchmark
path. [Reranking results](code-retrieval-staged-quality.md)

## Local benchmark

### Managed presets and batch size

F2LLM-v2-80M Q8_0 served 32 source excerpts with one in-flight request. Each batch size ran
twice over the same texts after warmup. These figures measure the embedding endpoint, including
the HTTP round trip, in texts per second.

| Runtime                     | Batch 1 | Batch 4 | Batch 16 |
| --------------------------- | ------: | ------: | -------: |
| CPU, one slot               |    20.6 |    19.9 |     20.2 |
| RTX 3060 Vulkan, one slot   |    80.6 |   250.2 |    265.8 |
| RTX 3060 Vulkan, four slots |    56.6 |   247.8 |    260.0 |

Both Vulkan runs offloaded 9 of 9 layers. The Vulkan server was ready in about 2 seconds.
`--parallel` controls sequence slots. A batch can use the GPU with one slot, and extra slots
did not improve throughput for this workload.

A separate cold index on the same 406 project files took 160.5 seconds with F2LLM managed and
187.0 seconds with Jina Code ONNX. The full pipeline created 1,617 and 1,621 chunks, respectively.
F2LLM spent 3.3 seconds on Dense startup, 15.9 seconds on preparation, and 140.9 seconds on
embedding and persistence. Jina spent 17.2 seconds on preparation and 165.1 seconds on embedding
and persistence, with Dense startup included in those stages. This run includes learned Sparse
inference and SQLite writes. It measures the everyday index workflow for two different models.

On a 44-file subset with 175 chunks, a Dense batch of four spent 11.5 seconds in Dense batches
and 13.2 seconds in Sparse batches. The same subset with a Dense batch of 16 took 12.1 and
16.1 seconds, respectively. Chunk preparation was about 1.1 seconds in both runs. The production
path also checks tokens, encodes longer chunks, and serializes Dense and Sparse batch work.

### Jina runtime comparison

This Windows run used pix commit `5092a51`, Node 26.15.1, Transformers.js 4.2.0, and a
GeForce RTX 3060 (12 GiB). The working tree's pix config selected
`jinaai/jina-embeddings-v2-base-code`, FP32, automatic device, and a Dense batch size of four.
The benchmark ran the same model through ONNX and the portable llama.cpp b13559 build, with
`Vulkan0` explicitly selected for the GPU run. There was one server slot and one in-flight request.

| Backend               | Load / ready (ms) | Query p50 (ms) | Short p50 (ms) | Long p50 (ms) | Short batch 4 (chunks/s) | Long batch 4 (chunks/s) |
| --------------------- | ----------------: | -------------: | -------------: | ------------: | -----------------------: | ----------------------: |
| ONNX FP32 DirectML    |              1052 |            9.2 |           51.5 |          88.9 |                     49.6 |                    17.7 |
| ONNX FP32 WebGPU      |              1343 |           15.1 |           18.3 |          63.6 |                     68.2 |                    17.3 |
| ONNX FP32 CPU         |               726 |           14.3 |           80.2 |         326.0 |                     12.6 |                     3.0 |
| ONNX q8 CPU           |               406 |            5.6 |           26.8 |         137.1 |                     36.9 |                     5.9 |
| ONNX q8 DirectML      |               692 |           17.0 |           90.3 |         119.2 |                     27.5 |                    14.4 |
| ONNX q8 WebGPU        |              1275 |           37.6 |           64.2 |         171.5 |                     19.8 |                     5.6 |
| llama.cpp Q8_0 CPU    |               828 |           14.1 |           33.2 |          90.5 |                     14.6 |                    11.1 |
| llama.cpp Q8_0 Vulkan |              2019 |            4.4 |            9.0 |          18.0 |                    123.2 |                    57.2 |

With Vulkan, warm single-chunk latency fell from 51.5 to 9.0 ms for short code and from 88.9 to
18.0 ms for longer code versus DirectML. Against the fastest FP32 ONNX result for each single-chunk
workload, it was 2.0× and 3.5× faster. ONNX q8 CPU had lower query latency and higher short-batch
throughput than llama.cpp CPU. Vulkan took about two seconds to reach readiness with the weights
already on disk, so keeping the server alive matters for one-shot queries.

The [benchmark script](../benchmarks/code-embedding.mjs) uses a 15-token query and four excerpts
each at 116–143 and 479–539 tokens. Each case uses three warmups and 20 sequential samples.
The ONNX path replicates pix's Dense pipeline and local token-limit check. The llama.cpp path times
the localhost HTTP call, inference and JSON decoding. Its separate tokenizer calls are outside the
timed interval. The corresponding GPU p95s were 5.2, 9.6, and 19.2 ms at batch size one. This measures
the Dense path only. It leaves out indexing, learned Sparse, and retrieval ranking. The FP32-to-Q8_0
comparison includes the effect of quantization. ONNX q8 and GGUF Q8_0 are separate encodings.

A separate run with the existing `pix bench` sampled actual repo chunks. FP32 DirectML reported
71.3 ms mean at batch size one and 21.0 chunks/s at batch size four. WebGPU reported 42.8 ms and
21.5 chunks/s respectively. CPU reported 224.8 ms at batch size one and hit the 20-second budget
at batch size four. ONNX CUDA failed to load. Those inputs were sampled independently of the fixed
workloads above.

With the model artifacts cached locally, run from the repo root:

```powershell
vp exec node benchmarks/code-embedding.mjs fp32 dml
vp exec node benchmarks/code-embedding.mjs q8 cpu
vp exec node benchmarks/code-embedding.mjs llama .pix/llama-b13559/llama-server.exe .pix/jina-code-q8_0.gguf
$env:PIX_BENCH_GPU_LAYERS = '99'
$env:PIX_BENCH_LLAMA_DEVICE = 'Vulkan0'
vp exec node benchmarks/code-embedding.mjs llama .pix/llama-b13559/llama-server.exe .pix/jina-code-q8_0.gguf
```

The script uses the local Transformers.js cache at `.pix/cache` and takes a path to an existing
llama-server binary and GGUF. The measured GGUF was 173 MB (SHA-256
`3bd1722f09350209aa3ada93df55882666c58194bfbbe81c30545d731cb4e7a`). The 162 MB ONNX q8 export had
SHA-256 `ed45870251c9f0cf656e78aab0d37a23489066df8a222bb1c8caf8a45f2cb16d`.
[llama.cpp b13559](https://github.com/ggml-org/llama.cpp/releases/tag/b13559),
[Jina ONNX exports](https://huggingface.co/jinaai/jina-embeddings-v2-base-code/tree/main/onnx),
[Jina GGUF Q8_0](https://huggingface.co/ggml-org/jina-embeddings-v2-base-code-Q8_0-GGUF)

## Runtime and protocol

Use a pinned system `llama-server` with an explicit GGUF artifact and the model's pooling mode. Upstream publishes Windows CPU, Vulkan, and CUDA builds. The WinGet manifest for `ggml.llamacpp` uses the Vulkan build and exposes `llama-server.exe`. Record the executable version and compute backend in measurements, including whether layers were actually offloaded. [llama.cpp releases](https://github.com/ggml-org/llama.cpp/releases), [WinGet manifest](https://github.com/microsoft/winget-pkgs/blob/master/manifests/g/ggml/llamacpp/b10236/ggml.llamacpp.installer.yaml)

- Start with `llama-server -m <model.gguf> --embedding --pooling <model-pooling> --host 127.0.0.1`. `GET /health` reports 503 while loading and 200 when ready. `POST /v1/embeddings` accepts a string or a batch of strings and returns L2-normalized pooled vectors in an indexed `data` array. Use `encoding_format: "float"`. The native `/embeddings` route uses a different response shape. [Server reference](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md), [Response formatter](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/server-common.cpp)
- Distinguish model context, server context and slots, logical batch (`-b`), and physical microbatch (`-ub`). Current server startup clamps the logical batch to the microbatch size in embedding mode because each sequence needs to fit in a single microbatch. Leave room for the task prefix and special tokens, then test mixed-length batches against the deployed version. [Server options](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md), [Startup code](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/server.cpp)
- The native `POST /tokenize` endpoint can serve as the tokenizer reference. Compare special-token handling and resulting lengths with the embedding request and measure HTTP round trips in AST chunking. A matching local tokenizer is an option if remote counts dominate. `llama-embedding` also supports multiple inputs and machine-readable output, which makes it useful for smoke tests and offline comparisons. Repeated CLI launches would include model loading in each invocation. [Tokenizer endpoint](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md#post-tokenize-tokenize-a-given-text), [Embedding executable](https://github.com/ggml-org/llama.cpp/blob/master/examples/embedding/README.md)

## Model candidates

| Candidate                    | Why test it                                                                               | Model and deployment details                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jina Embeddings v2 Base Code | Existing pix ONNX baseline and the best control for a runtime comparison.                 | Apache-2.0, 768 dimensions, mean pooling. The pix registry sets a 2,048-token ceiling against the model's 8,192-token limit. The upstream converter supports JinaBert v2, including a RoBERTa tokenizer branch. A conversion still needs a tokenizer and retrieval parity check against pix's ONNX path. [Jina card](https://huggingface.co/jinaai/jina-embeddings-v2-base-code), [Converter](https://github.com/ggml-org/llama.cpp/blob/master/conversion/bert.py), [pix registry](../src/domain/models.ts)                                                                                                                              |
| Jina Code Embeddings 0.5B    | Code-specialized model with first-party GGUFs and explicit retrieval task instructions.   | CC BY-NC 4.0. Use last-token pooling and the documented `nl2code` prefixes on both query and passage. The card reports 32,768 tokens and recommends at most 8,192. The server returns 896 dimensions. For a smaller Matryoshka vector, slice on the client and renormalize if unit norm is required. First-party weights include F16, Q8_0 (531 MB), and IQ4_NL (353 MB). Start at Q8_0 for comparison and measure the retrieval effect of smaller quantizations. [Jina GGUF card](https://huggingface.co/jinaai/jina-code-embeddings-0.5b-GGUF), [Artifact list](https://huggingface.co/jinaai/jina-code-embeddings-0.5b-GGUF/tree/main) |
| Qwen3 Embedding 0.6B         | Small Apache-2.0 option with first-party GGUFs and documented support for code retrieval. | General-purpose instruction-aware model, 32K context, up to 1,024 dimensions. Use last-token pooling. Qwen's reference applies a task instruction to the query and embeds documents directly. Official GGUFs include Q8_0 and F16. Verify any requested dimension reduction against the actual server response. [Qwen GGUF card](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF), [Reference prompt format](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)                                                                                                                                                                      |
| Nomic CodeRankEmbed          | Small code-specialized candidate at 137M parameters under MIT.                            | Nomic documents the query instruction and embeds code without it. The upstream llama.cpp converter fix was tested on this model. Use a build containing that fix and verify pooling, tokenizer behavior, and retrieval parity with the publisher's reference before relying on a converted checkpoint. [Nomic model card](https://huggingface.co/nomic-ai/CodeRankEmbed), [Upstream conversion fix](https://github.com/ggml-org/llama.cpp/pull/25996)                                                                                                                                                                                     |
| Nomic Embed Code 7B          | Apache-2.0 code-specialized quality comparison for machines that can host a larger model. | Nomic supplies GGUF quantizations and a llama-server example using last-token pooling. Apply its code-search query prefix and embed passages directly. The publisher reports CodeSearchNet results, which are separate from pix's repository-level retrieval evaluation. [Nomic model card](https://huggingface.co/nomic-ai/nomic-embed-code), [Nomic GGUF card](https://huggingface.co/nomic-ai/nomic-embed-code-GGUF)                                                                                                                                                                                                                   |

Nomic reports 77.9 vs. 67.2 MRR on CodeSearchNet and 60.1 vs. 58.4 nDCG@10 on CoIR for
CodeRankEmbed versus Jina v2 Base Code. This makes CodeRankEmbed a candidate for pix's
local retrieval benchmark. Qwen3 0.6B has a first-party deployment artifact.
[Nomic benchmark results](https://huggingface.co/nomic-ai/CodeRankEmbed#performance-benchmarks),
[Qwen GGUF files](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/tree/main)

## Effect v4 client and wrappers

The published `@effect/ai-openai-compat@4.2.1` declares peer dependency `effect@^4.2.1`.
The local smoke test wired its `OpenAiEmbeddingModel.layer` to `OpenAiClient.layer` at
`http://127.0.0.1:18938/v1` through Effect's `FetchHttpClient.layer`. Numeric output worked for
both single and batch embedding calls. All three inputs returned 768 finite values and each
batch vector matched its single-input result to floating-point precision. Cosine similarity
against the corresponding ONNX q8 vectors ranged from 0.987 to 0.993 on those inputs. Full
retrieval parity still needs corpus evaluation. The compatibility provider covers the embedding
call. A pix adapter would use Effect HTTP for llama.cpp tokenization and readiness, and keep
the GGUF artifact and preprocessing settings in the Dense cache identity.
[OpenAiEmbeddingModel API](https://effect.website/docs/v4/api/ai-openai-compat/OpenAiEmbeddingModel),
[npm package](https://www.npmjs.com/package/@effect/ai-openai-compat/v/4.2.1)

- **Direct Effect HTTP.** pix pins Effect 4.2.1. The installed public `effect/http` exposes `HttpClient`, request JSON encoding, `HttpClient.filterStatusOk`, response schema decoding, and `FetchHttpClient.layer`. This covers `/v1/embeddings`, `/tokenize`, and `/health` with the existing dependency. Decode finite vectors, enforce configured dimensions and exactly one vector per input index, then restore input order at the boundary. The OpenAI-shaped response's `model` field can echo the request, so use the pinned deployment and model artifact for identity. [pix dependency pins](../package.json), [Effect HTTP source](https://github.com/Effect-TS/effect/tree/main/packages/effect/src/http), [llama.cpp response formatter](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/server-common.cpp)
- **Runtime wrappers.** `node-llama-cpp` offers in-process model loading and `createEmbeddingContext` / `getEmbeddingFor`. It ships platform-specific binaries and may build llama.cpp when no binary loads. Assess its embedded runtime, batched behavior and packaging separately from a system executable. Ollama provides a managed local runtime and an OpenAI-compatible embeddings endpoint. Its native `/api/embed` batches inputs and defaults to truncation, which can explicitly be disabled there. [Node binding guide](https://node-llama-cpp.withcat.ai/guide/embedding), [Node native builds](https://node-llama-cpp.withcat.ai/guide/building-from-source), [Ollama native endpoint](https://docs.ollama.com/api/embed), [Ollama OpenAI endpoint](https://docs.ollama.com/api/openai-embeddings)

## What to verify in pix

1. Compare existing ONNX Jina v2 with a matched GGUF if conversion is viable, then compare Qwen3 0.6B, CodeRankEmbed, and Jina 0.5B where its license fits the intended use. Evaluate Dense-only and fused retrieval on the same pix queries. Record retrieval quality, cold readiness, warm indexing throughput, query latency, peak memory, and tokenizer/HTTP time. Fix the chunk set where possible for model comparison and run normal token-aware indexing separately for the end-to-end comparison. [pix benchmark guide](../benchmarks/README.md), [ADR 0016](adr/0016-ast-aware-chunking.md)
2. Verify ordered multi-input results against single-input results, finite vectors and dimensions, special tokens, and readable failure for oversize inputs. The current Dense port also supplies token counts and model limits. Learned Sparse is still part of the composite chunk budget, so a wider Dense context alone does not raise pix's effective chunk ceiling. [Dense port](../src/domain/ports.ts), [pix model limits](../src/domain/models.ts), [ADR 0016](adr/0016-ast-aware-chunking.md)
3. Use a distinct Dense index and cache identity when the vector contract changes. Include model artifact/revision, quantization, pooling, task formatting, and output dimensions in the compatibility decision. Current Dense reuse keys already include model, dimensions, and dtype alongside the text hash. A backend switch behind the same model ID needs an explicit compatibility check before reusing vectors. Numeric HTTP vectors can use the existing Float32 storage path. [ADR 0008](adr/0008-embedding-internal-representation.md), [ADR 0017](adr/0017-incremental-index-and-lazy-source-loading.md), [ADR 0018](adr/0018-sqlite-index-and-vector-search.md)
