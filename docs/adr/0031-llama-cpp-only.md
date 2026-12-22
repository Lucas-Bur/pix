# 0031: llama.cpp is the only model runtime

## Status

Accepted. Replaces ADR-0012 and the ONNX parts of ADR-0008, ADR-0020, and ADR-0024.

## Context

Since ADR-0024, new projects run Dense and learned Sparse on llama.cpp. ONNX Runtime stayed for older
projects and as the source of the Sparse tokenizer, through `@huggingface/transformers`. Its install script
downloads CUDA libraries from nuget.org, which makes `npm install` fail on networks that block it. The second
runtime also needed its own model registry, precision setting, device probing, and config repair.

## Decision

- Remove ONNX Runtime and Transformers.js. Dense and Sparse need a llama-server, either the one that pix
  installs or one on PATH.
- Tokenize Sparse queries and documents with `@huggingface/tokenizers` (Apache-2.0, plain JavaScript, no
  dependencies). llama-server cannot do it, because the converted Sparse GGUF has a placeholder vocabulary, and
  queries should not wait for a model.
- Pin `tokenizer.json` by SHA-256 like the IDF table. A changed file would silently change the weights.
- Remove `embedder.dtype`, `sparseEmbedder.model`, and `pix config heal`. A preset model needs only its name.
  Any other invalid setting is an error that names the field.
- `pix bench` compares batch sizes. llama.cpp chooses the device.

## Evidence

The new tokenizer returned the same token IDs as Transformers.js for 856 texts: this repository in blocks of 40
lines, plus Unicode, control characters, and special tokens in plain text.

## Consequences

- Intel Macs need their own `llama-server` on PATH, because pix has no build for them.
- MiniLM and BGE Small are no longer available as Dense models. Jina v2 Code remains as a GGUF.
- Existing llama.cpp indexes stay valid, except in linked worktrees, which index once completely. The Dense entries of the shared embedding cache have a new key and
  are computed again when needed.
