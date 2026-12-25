# 0037: Copies by token structure, related places by vectors

## Status

Accepted.

## Context

`pix similar` finds places like a given piece of code. Users mean two things by that: copies that need the same change,
and other code about the same topic.

The stored Dense vectors alone do not find copies reliably. In the pix repository, the only clone that fallow
reports was the tenth of 15 files. A comparison of syntax trees without names found it at once, but it finds no
related code.

## Decision

- The output has two lists with separate scores: `copies` and `related`.
- Copies are found by the sequence of tokens, not by the syntax tree. All names count as equal, and so do all strings and
  all numbers. Comments, imports, and header guards are left out. Runs of six tokens are hashed, and a window
  with the length of the place moves over each file. The score is the weighted share of common runs, and runs that occur in many
  files weigh less.
- Nothing of this is stored. A search reads all code files again.
- A place needs 20 runs, and a copy a score of 0.6.
- Related places are the chunks closest to the average Dense vector of the place, without a threshold, because cosine
  values depend on the model.

## Evidence

Measured on 2026-12-25 with trpc, django-oscar, nowinandroid, leveldb, and petclinic-ms.

- jscpd 4 reported 238 clones of at least 60 tokens that are not only imports. The search found all of them, 235 among the
  first five places.
- 41 best matches with a score of at least 0.6 were read. They were chosen by size and score from random functions.
  38 were real counterparts.
- For 24 random chunks of leveldb, Elk, and petclinic-ms, the first related place was nearly always about the same topic.
- Reading and hashing took 0.3 s for the 1,343 code files of trpc (5.7 MB), and the comparison 0.2 s.

## Consequences

- Copies are found in every language, also without a parser and with syntax errors.
- The index format stays the same.
- A copy with half of its statements replaced is not found, and neither is a small part of the place on its own.
- The time grows with the size of the project, because every file is read.
