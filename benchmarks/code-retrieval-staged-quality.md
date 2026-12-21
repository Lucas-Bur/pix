# First-stage retrieval and LateOn reranking in pix

## Measured results

The run covers 180 queries, grouped into 45 authored intents, over 1,950
chunks: FastAPI 477, fd 167, T3 Code 1,306. Scores are macro-averaged over
query forms and shown on a 0–100 scale. The table compares deployed weight
formats on the same chunks. The production router was held fixed and these
corpora already contribute to its research history, so this is a paired
comparison on pix's authored queries.

| Dense model               | Dense nDCG@20 | Hybrid nDCG@20 | Hybrid MRR@20 | Hybrid R@20 | Hybrid R@50 | Hybrid R@100 |
| ------------------------- | ------------: | -------------: | ------------: | ----------: | ----------: | -----------: |
| Jina v2 Code ONNX FP32    |         55.10 |          59.53 |         51.37 |       86.94 |       92.78 |        98.89 |
| F2LLM-v2-80M Q8_0         |         62.49 |          63.17 |         55.54 |       89.17 |       97.22 |        99.72 |
| Bekko a25m Q8_0           |         61.05 |          60.30 |         52.03 |       88.89 |       93.89 |        97.50 |
| Qwen3 Embedding 0.6B Q8_0 |         68.19 |          63.77 |         56.61 |       89.44 |       95.00 |        98.61 |

Qwen had the highest aggregate nDCG@20 without reranking. Qwen Dense alone scored
68.19 and recovered 99.72% of gold targets by rank 100. The fixed hybrid router
reduced those figures to 63.77 and 98.61% with Qwen. The hybrid result is a
baseline for recalibrating fusion with this model. F2LLM provided the best
hybrid candidate coverage and had the best hybrid nDCG@20 on T3 Code
(72.80 versus Qwen's 68.95). Its Q8_0 artifact is 91 MB versus Qwen's 639 MB.
F2LLM's hybrid top 100 covered every authored target for 179 of 180 queries.
It reached 97.22% mean recall already at 50 candidates.

| Hybrid first stage   | No reranker nDCG@20 | LateOn on 20 | LateOn on 50 | LateOn on 100 | R@20 without | R@20 after LateOn on 50 | R@20 after LateOn on 100 |
| -------------------- | ------------------: | -----------: | -----------: | ------------: | -----------: | ----------------------: | -----------------------: |
| Jina v2 Code         |               59.53 |        59.56 |        59.37 |         59.45 |        86.94 |                   89.17 |                    89.72 |
| F2LLM-v2-80M         |               63.17 |        60.14 |        60.25 |         59.56 |        89.17 |                   91.94 |                    90.28 |
| Bekko a25m           |               60.30 |        59.88 |        60.21 |         59.81 |        88.89 |                   91.94 |                    91.11 |
| Qwen3 Embedding 0.6B |               63.77 |        60.44 |        59.86 |         59.74 |        89.44 |                   91.11 |                    90.83 |

LateOn raised Recall@20 in the wider pools. The extra gold coverage came with
lower point estimates for nDCG@20 and MRR@20 for the strongest first-stage
configurations. For example, F2LLM plus LateOn at 50 improved Recall@20 by
2.78 points and reduced nDCG@20 by 2.92 points. Approximate 95% paired bootstrap
intervals with intent blocks within each repository span zero for all
nDCG@20 differences. For F2LLM at 50 the interval was −10.23 to +4.73 points.

With the INT8 CPU model loaded and candidate vectors recomputed for each
request, six natural questions gave median elapsed times of 0.43 s for 20
candidates, 1.10 s for 50, and 2.19 s for 100. These include query and document
encoding and MaxSim, and exclude loading source from disk. The cached quality
run stored about 96 MiB of projected Float32 payload across the three corpora,
before runtime overhead. The benchmark supports using search without an
always-on reranker. For a recall-focused optional experiment, F2LLM with a
50-candidate budget is the starting point supported by these measurements.

## What the two runs measure

With the existing production fusion, measure nDCG@10, nDCG@20, MRR@20 and
Recall@20 for stand-alone search. For a second stage, measure Recall@20,
Recall@50 and Recall@100 of the same first-stage ranking. Recall at the
candidate cutoff bounds the recall any reranker can deliver on that pool.
All-target success at the cutoff also exposes queries missing one of several
authored gold symbols.

The Dense run uses the production AST chunker, combined Dense/Sparse token
budget, exact symbol labels and four query forms from the pinned retrieval
corpora. Jina v2 Code is the ONNX FP32 baseline. The three llama.cpp
challengers use Q8_0 and identical chunks, lexical rankings and learned Sparse
rankings. Query instructions for F2LLM and Qwen are applied to queries only.
The benchmark ranks the Dense channel alone and the existing five-channel
configuration. Fusion weights and candidate depth stay fixed for this model
comparison.

The LateOn run takes the first 20, 50 and 100 candidates of each fixed hybrid
ranking. It embeds queries and candidate documents using the pinned
LateOn-Code-edge INT8 ONNX graph with the published prefix IDs and token
masks, then sorts by MaxSim. Quality measurement reuses projected vectors
across pools. A separate warm-session sample encodes candidate texts again
for every measured request to estimate the cost of running without a
persistent token-vector index.
[LateOn artifact and config](https://huggingface.co/lightonai/LateOn-Code-edge/tree/07ef20f406c86badca122464808f4cac2f6e4b25),
[PyLate prefix and masking logic](https://github.com/lightonai/pylate/blob/main/pylate/models/colbert.py)

## Local serving check

llama.cpp b13559 served the gpustack BGE Reranker v2 M3 Q4_K_M with
`--reranking --pooling rank`. An HTTP request to `/v1/rerank` returned a
finite score for each of three texts and put the token-limit implementation
first. This was an API smoke test. The LateOn-Code-edge INT8 ONNX graph
returned 48 projected dimensions per token with ONNX Runtime. Passing that
artifact directly to llama.cpp failed at the GGUF reader. A model-specific
conversion would also have to preserve the trained projection and token masks,
then furnish MaxSim somewhere in the pipeline.
[BGE GGUF artifact](https://huggingface.co/gpustack/bge-reranker-v2-m3-GGUF/tree/3093af0),
[llama.cpp serving contracts](https://github.com/ggml-org/llama.cpp/blob/b13559/tools/server/README.md)

An optional Pix reranker can sit between hybrid ranking and the user-facing
cutoff. It would load the selected candidate texts and return scores keyed by
candidate index. A native rank-pooling server can implement that port through
Effect HTTP. LateOn can implement the same port through ONNX and MaxSim.

## Reproduce

The benchmark reads the current Pix ONNX cache and the portable
`.pix/llama-b13559/llama-server.exe`. Use the artifacts in the
[Dense research note](code-retrieval-dense-research.md) and put the LateOn
`model_int8.onnx`, `onnx_config.json`, `config.json`, `tokenizer.json` and
`tokenizer_config.json` from the revision above in `.pix/lateon-code-edge/`.

```powershell
$env:PIX_RUN_STAGED_QUALITY = '1'
$env:PIX_STAGED_REPOS = 'fd,fastapi,t3code'
vp test --config benchmarks/vite.config.ts --run benchmarks/tests/staged-quality.test.ts
vp test --config benchmarks/vite.config.ts --run benchmarks/tests/lateon-reranking.test.ts
```

By default, the raw measurements go to `.pix/staged-dense-quality.json`
and `.pix/staged-lateon-quality.json`. The latter reads the frozen candidate
lists from the former.

SHA-256 of tested model artifacts:

| Artifact         | SHA-256                                                            |
| ---------------- | ------------------------------------------------------------------ |
| F2LLM Q8_0       | `fb2a92e51dba7120d5369704502520814775b27c116d27ed039690106bf224ee` |
| Bekko Q8_0       | `f905325002c0ac60729f0abefaf5ea515a8e233f74fe07445ec2a613b5694795` |
| Qwen Q8_0        | `06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439` |
| LateOn INT8 ONNX | `eac35bdaa862e2762e6455337f7a3e704b05dbc4259f00929fcc8e10207f11c7` |
| BGE rank Q4_K_M  | `e186a244ed455b4ab66ec64339ce7427a6ae13f5c0b5e544de96e50f0f8b3673` |
