# 0024: Learned Sparse on llama.cpp

## Status

Accepted as an opt-in runtime. ONNX stays the default until pix can install llama.cpp with the user's
consent on every platform.

## Context

ADR-0020 made learned Sparse a required channel that runs a masked-language model through ONNX Runtime.
Dense and reranking already run on llama.cpp, so Sparse is the main reason to keep ONNX Runtime for
projects that use a GGUF preset. It is also the slowest step of indexing: every position produces 30,522
logits, which have to leave the GPU before pooling.

llama.cpp loads BERT encoders but drops the prediction head that turns token states into vocabulary
weights. Pix must not depend on a llama.cpp fork, on its own native build, or on a model trained for this
project.

## Decision

- Add `opensearch-project/opensearch-neural-sparse-encoding-doc-v2-mini` (22.7M parameters, Apache-2.0),
  pinned by commit SHA and SHA-256, as a second document model. `pix config --sparse onnx|llama.cpp`
  selects the runtime.
- Convert the published checkpoint locally. The head's dense layer, GELU, and LayerNorm fit exactly into
  one more BERT layer, so an unmodified llama-server returns head states with `--pooling none`. The
  SHA-256 of the converted file is pinned too.
- Compute the last step, the dot product with the tied token embeddings, in the adapter. Do it only for
  the token at its own position. A document vector therefore contains no expansion terms.
- Keep tokenizer, query encoding, and IDF. The `idf.json` of both models is byte-identical.
- Send token IDs instead of text. The GGUF carries a placeholder vocabulary because llama.cpp refuses to
  serve a model without one.

## Evidence

The converted model matches the original PyTorch model on 100 code chunks with a mean cosine similarity
of 0.999997. The complete adapter stays above 0.999 on every one of the 96 chunks checked.

Sparse channel alone on fd, FastAPI, t3code, beets, and alacritty (300 queries):

| Document model                     | nDCG@20 | R@20 |
| ---------------------------------- | ------: | ---: |
| v3 Distill, ONNX (current default) |    46.8 | 78.0 |
| v2 Mini, all vocabulary terms      |    46.4 | 79.8 |
| v2 Mini, own token only            |    46.6 | 79.8 |
| BGE-M3 Sparse                      |    44.1 | 73.3 |

Fused with Qwen3 Embedding and with F2LLM, v2 Mini and v3 Distill gave the same results within the
paired bootstrap intervals. The queries are English, and the corpora were also used in earlier retrieval
research.

Time spent in the Sparse encoder for the 329 chunks of fd, including server start:

| Runtime            | GPU (CUDA) |  CPU |
| ------------------ | ---------: | ---: |
| ONNX, v3 Distill   |       43 s | 41 s |
| llama.cpp, v2 Mini |   7 - 10 s | 14 s |

The ONNX CPU value extrapolates from 124 ms per chunk in a smaller sample.

## Alternatives

- **BGE-M3** works without folding, but ranks worse and needs 634 MB.
- **Low-rank vocabulary projection** inside the GGUF would restore expansion terms. Rank 128 lost two
  points of nDCG@20, and expansion terms brought no measurable gain here.
- **SPLADE-Code and the Naver SPLADE models** have non-commercial licenses.
- **Hosting the converted GGUF** would remove the converter from pix. It needs a publisher account and a
  maintained repository.

## Consequences

- Switching the runtime changes the Sparse contract, so the next index run encodes every chunk again.
- The tokenizer still comes from Transformers.js. Removing ONNX Runtime also requires a tokenizer
  without that package and a GGUF default for Dense.
- One token state is 384 JSON numbers, about 2.6 MB per full chunk. Four parallel requests hide most of
  that cost. A future llama-server with a binary response would remove it.
