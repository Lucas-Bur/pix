# Dense code retrieval model research

Research snapshot: 2026-12-21. This is a shortlist for a local, dense code retriever. The benchmark numbers below are evidence for candidate selection, not a prediction of quality on pix's chunks or query distribution.

## Findings

### Local llama.cpp compatibility

The `mradermacher/F2LLM-v2-80M-GGUF` Q8_0 artifact is 91.1 MB and worked with
llama.cpp b13559 using last-token pooling. The Effect client returned three
320-dimensional finite vectors with identical single and batch outputs on our
smoke inputs. Tokenization included the EOS token, and the bundled pix CLI
indexed and queried a small TypeScript project. Reindexing reused unchanged
files and rebuilt the Dense index when the configured artifact changed.
SHA-256 of the tested GGUF:
`fb2a92e51dba7120d5369704502520814775b27c116d27ed039690106bf224ee`.
The separate CrispEmbed Q8_0 artifact uses `decoder_embed`, which b13559 rejected
as an unknown architecture. This validates the first artifact's serving
contract. It leaves reference-vector parity and corpus-level retrieval to be measured.
[Tested GGUF](https://huggingface.co/mradermacher/F2LLM-v2-80M-GGUF/tree/main),
[CrispEmbed artifact](https://huggingface.co/cstr/f2llm-v2-80m-GGUF)

The author's Bekko a25m Q8_0 (137 MB) also worked with b13559 using mean pooling.
It returned 384 finite values with identical single and batch outputs on the
same three inputs. Its name refers to about 25M active parameters, while the
CodeRAG leaderboard counts about 123M total parameters. It reports 62.08 on
CodeRAG, making the MIT-licensed multilingual encoder a useful compact challenger.
[Bekko GGUF card](https://huggingface.co/hotchpotch/bekko-embedding-v1-a25m-GGUF),
[CodeRAG](https://leaderboard.mteb.org/benchmark/CodeRAG)

### MTEB-Code, CoIR and CodeRAG screening

The MTEB Code v1 table lists 67.97 for F2LLM-v2-80M with 58% zero-shot tasks,
75.42 for Qwen3 Embedding 0.6B with 100%, and 66.64 for LateOn-Code-edge
with 8%. The zero-shot column describes disclosed training overlap. Check it before
comparing headline means. Find shared task rows: in the CodeTransOceanContest
task, the leaderboard lists 75.80 for F2LLM-v2-80M and 75.36 for LateOn-Code-edge.
For CoIR, use the task views (such as CodeSearchNet) and recompute an average on
the same evaluated query sets. Nomic's published CoIR experiment reports 60.1
for CodeRankEmbed and 58.4 for Jina v2 Base Code using its own protocol.
CodeRAG is a separate suite: its leaderboard reports 56.46 for F2LLM-v2-80M and
34.75 for BM25s with the versions shown. Pin the task results before adopting
any score into a model-selection gate.
[MTEB Code v1](https://leaderboard.mteb.org/benchmark/MTEB-Code-v1),
[MTEB zero-shot definition](https://docs.mteb.org/get_started/usage/leaderboard/),
[CodeTransOceanContest](https://leaderboard.mteb.org/tasks/CodeTransOceanContest),
[CoIR paper](https://arxiv.org/abs/2407.02883),
[Nomic CoIR comparison](https://huggingface.co/nomic-ai/CodeRankEmbed#performance-benchmarks),
[CodeRAG](https://leaderboard.mteb.org/benchmark/CodeRAG)

Papr's Apache-2.0 `papr-embed-code-1-0.6b` is a Qwen3-derived specialist.
The model card reports 77.19 nDCG@10 across CoIR-10 and discloses training on
the train splits of all ten tasks. Its published INT8 ONNX is 1.12 GB.
GGUF conversion and parity remain open. The CodeFuse C2LLM 0.5B card adds
PMA (pooling by multihead attention) on top of its Qwen2.5 base, so the
usual Qwen last-token path does not reproduce that model.
[Papr model card](https://huggingface.co/papr-ai/papr-embed-code-1-0.6b),
[CodeFuse pooling clarification](https://huggingface.co/codefuse-ai/C2LLM-0.5B/discussions/1)

### Comparable code-specific retrieval evidence

CoREB v202603 reports first-stage dense retrieval on three complementary tasks: text-to-code, code-to-text, and code-to-code. It uses graded relevance, with nDCG@10 and Recall@10; overall scores are query-count-weighted. This is materially more useful for code search than a single generic MTEB aggregate. The paper says code-specialized models generally beat similarly sized general encoders. Its current table gives:

| Model                | Params | Text→Code nDCG@10 | Code→Text | Code→Code | Overall nDCG@10 | Overall Recall@10 |
| -------------------- | -----: | ----------------: | --------: | --------: | --------------: | ----------------: |
| F2LLM-0.6B           |   0.6B |              .344 |      .665 |      .334 |            .491 |              .654 |
| Qwen3-Embedding-0.6B |   0.6B |              .349 |      .617 |      .384 |            .477 |              .641 |
| Qwen3-Embedding-4B   |     4B |              .390 |      .728 |      .392 |            .546 |              .717 |
| F2LLM-4B             |     4B |              .407 |      .763 |      .500 |            .581 |              .768 |

These are not MTEB averages, and they are not scores for F2LLM-v2-80M: the paper's compared F2LLM sizes start at 0.6B. The benchmark is newly available in MTEB as `CoREB(v1)`, but the MTEB integration and paper release are later than the initial cited benchmark snapshot. Check benchmark version before comparing copied numbers. CoREB's source page describes counterfactually rewritten LiveCodeBench tasks in five programming languages, three retrieval directions, and contamination-limited timed releases.

### Candidate models

| Candidate                        | Size / license                                                  | What is verified                                                                                                                                                                                                                                                                                                   | GGUF and runtime status                                                                                                                                                                                                                                                                                                                  | Assessment                                                                                                                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Qwen/Qwen3-Embedding-0.6B`      | 0.6B, Apache-2.0                                                | Official Qwen report gives MTEB-Code retrieval mean 75.41 (their stated retrieval-subset protocol); 1024-d output, 32K context, instruction-aware and MRL. CoREB v202603 overall nDCG@10 .477.                                                                                                                     | **Official** `Qwen/Qwen3-Embedding-0.6B-GGUF` repo exists, Apache-2.0, Q8_0 and F16. Qwen/HF instructions document `llama.cpp` embeddings server.                                                                                                                                                                                        | Best low-risk GGUF baseline; reasonable CoREB performance but weaker than specialized models on code-to-text and below F2LLM-4B. Use the embedding endpoint / feature extraction path, not generation output.                              |
| `codefuse-ai/F2LLM-v2-80M`       | 80.1M, Apache-2.0                                               | Fully open family (weights, data, training code, paper, card); 320-d, very small. MTEB lists CodeSearchNet, CodeSearchNetCCR and XCodeEval code tasks on model page, but the live page's benchmark scores were not exposed in the retrieved text. This exact 80M variant was not in the CoREB paper's model table. | Community conversion `cstr/f2llm-v2-80m-GGUF` has F32 and Q8_0, with its own reported cosine parity against SentenceTransformers. `mradermacher` has static quants. Not an upstream CodeFuse GGUF. CrispEmbed use is documented by the cstr card; do not assume llama.cpp's embedding pooler handles it correctly without parity checks. | Attractive footprint; likely worth local testing. Do not extrapolate CoREB results from F2LLM-0.6B to this pruned 80M model. Verify tokenizer, pooling, prompt prefix, normalization, and output parity in the intended converter/runtime. |
| `nomic-ai/CodeRankEmbed`         | ~137M-class code model; check current card for license metadata | Purpose-built for code retrieval; Hugging Face model card documents SentenceTransformers use with `trust_remote_code=True`. It is a notable compact specialist omitted by generic embedding shortlists. I did not find a directly comparable CoREB result in the retrieved benchmark table.                        | No clearly authoritative official GGUF artifact or verified upstream conversion surfaced in this search. Treat custom GGUF conversion as unverified. Remote code means deployment also needs a trust/code review.                                                                                                                        | Strong candidate for native Python/ONNX evaluation; weaker fit for a strict GGUF-only backend until conversion and output parity are demonstrated.                                                                                         |
| `Qwen/Qwen3-Embedding-0.6B-GGUF` | Same upstream Qwen model                                        | Same quality evidence as above.                                                                                                                                                                                                                                                                                    | Official embedding GGUF (Q8_0 639 MB; F16 1.2 GB per HF metadata). `llama.cpp` advertises an embeddings server workflow.                                                                                                                                                                                                                 | Most credible ready-made GGUF candidate among these three.                                                                                                                                                                                 |

Additional candidates surfaced in CoREB: `jinaai/jina-embeddings-v2-base-code`/newer Jina code embeddings (specialized and high scores, but inspect current license, architecture and artifacts per revision), and `C2LLM-0.5B` (specialized; CoREB overall nDCG@10 .603, Recall@10 .800). They merit follow-up if broader licensing/artifact research is desired. CoREB's 0.5B Jina code model reached .588 overall nDCG@10 and .677 on code-to-code; no direct compatibility claim is made here. `C2LLM-0.5B` achieved .603 overall and .656 code-to-code. Neither result establishes GGUF availability.

## Serving and conversion questions

For dense retrieval, model architecture alone does not define the output contract. Confirm the exact tokenizer and special tokens, query/document instruction treatment, pooling (last/EOS token versus mean), truncation, normalization, MRL dimensions, and whether the serving API returns a single embedding vector per input. The upstream Qwen report says its embedding output is the final `[EOS]` hidden state. A text-generation server that returns token embeddings or logits is not automatically equivalent.

The verified Qwen GGUF conversion is the cleanest path because the model owner publishes the GGUF and llama.cpp documents embedding serving. The official files listed were F16/Q8_0; third-party Q4 variants exist but are not the same provenance. The F2LLM-80M artifacts are community conversions with useful parity claims from their publisher, but use the stated CrispEmbed route as the evidence-backed option and independently verify any llama.cpp conversion. CodeRankEmbed needs more investigation before considering GGUF: its card's remote SentenceTransformers path is not a proof of llama.cpp compatibility.

License statement refers to model weights/card license only. Dataset licenses and training-data redistribution terms may differ; F2LLM is unusually transparent about publishing its training data, but review those dataset terms separately before redistributing a bundled corpus.

## Comparability and caveats

- Qwen's published MTEB-Code score 75.41 is the authors' aggregate over retrieval subsets (their blog says top-100 retrieval candidates for its reranker comparison). It is not the same metric or protocol as CoREB's nDCG@10 / Recall@10.
- MTEB's F2LLM-v2-80M model page names CodeSearchNet, CodeSearchNetCCR, and XCodeEval tasks, but the accessible leaderboard page was dynamically rendered and did not reveal usable score rows. Do not quote a score until fetched from a fixed MTEB results file/version.
- CoREB's 2026 paper compares F2LLM-0.6B/1.7B/4B, not v2-80M, and does not include CodeRankEmbed. The score table is comparable across the listed models inside that experiment only.
- CoREB highlights a notable task split: code-to-text is easier than text-to-code; short keyword text-to-code queries are difficult for all models. For pix, test repository-local query types and cross-language code matches instead of selecting by a single benchmark average.
- Artifact existence does not verify output parity, throughput, memory use, or Windows support in pix's desired backend. Those require a controlled local evaluation on identical inputs.

## Cross-check points for the Sparse and Late Interaction researchers

- Keep the candidate evaluation subset fixed across retrieval families. CoREB's three directions are useful complementary code-specific probes; avoid comparing its numbers directly to generic MTEB means.
- Confirm whether each model supports a single-vector dense contract. Multi-vector/late-interaction and learned sparse outputs should be reported as separate retrieval channels and not inferred from dense GGUF support.
- Capture license at the exact artifact/revision and distinguish publisher GGUF from community conversion. For compact candidates, report model bytes, resident memory, embedding dimensions and context limit alongside quality.
- For short natural-language-to-code queries, include a difficult split: CoREB's analysis reports near-zero nDCG@10 for its short “Search” subtask across the evaluated models.

## Sources

- CoREB benchmark description and paper: [benchmark page](https://hq-bench.github.io/coreb-page/), [arXiv paper](https://arxiv.org/abs/2605.04615), [MTEB CoREB benchmark](https://leaderboard.mteb.org/benchmark/CoREB-v1). Table values above are from the paper's first-stage CoREB v202603 table.
- Qwen primary sources: [Qwen3 Embedding report/blog and results](https://qwenlm.github.io/blog/qwen3-embedding/), [paper](https://arxiv.org/abs/2506.05176), [official Qwen GGUF repository](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF).
- F2LLM: [F2LLM-v2-80M model card](https://huggingface.co/codefuse-ai/F2LLM-v2-80M), [MTEB model page](https://leaderboard.mteb.org/models/codefuse-ai/F2LLM-v2-80M), [paper](https://arxiv.org/abs/2603.19223), [community GGUF conversion with parity notes](https://huggingface.co/cstr/f2llm-v2-80m-GGUF).
- CodeRankEmbed: [Nomic model card](https://huggingface.co/nomic-ai/CodeRankEmbed).
- MTEB task definitions: [available benchmarks](https://docs.mteb.org/overview/available_benchmarks/), [retrieval task notes](https://docs.mteb.org/overview/available_tasks/retrieval/).
