# 0036: PDFs are searched by page

## Status

Accepted. Extends ADR-0005, ADR-0017, and ADR-0035.

## Context

Specifications often lie next to the code as PDF files. pix skipped them, because it assumes that a file is text:
offsets of a chunk point into the file, and a query reads the text of its results from there. The lines of
extracted text do not exist in a PDF. A PDF can also be encrypted, scanned, or damaged, and native PDF code can
crash or run forever on a bad file.

## Decision

### Extractor

- The parser is LiteParse 2.26.0 by LlamaIndex, Apache-2.0. Its package also contains PDFium, Tesseract, Leptonica,
  FreeType, and others under their own licenses, but no license texts. `pix parser add pdf` installs
  the npm package for the current system, 35 MB, with a pinned SHA-256. There are packages for Linux, macOS, and
  Windows, each for x64 and arm64.
- pix uses only the native module and turns text recognition off. Otherwise LiteParse downloads recognition
  models on its own. It hands files that are not PDFs to LibreOffice, so pix checks the header first.
- Each PDF is read in a process of its own that gets the bytes and returns the pages in groups of 50. pix ends it when a
  group takes longer than 60 seconds or the process needs more than 2 GB of memory. A crash or a hang costs one file and not the index.
- pix reads two PDFs at the same time, so all PDF processes together need at most about 4 GB. Six PDFs with 2,004 pages
  took 14.4 seconds one by one, 7.9 with two at a time, 7.3 with three, and 6.9 with eight. A search of several projects
  runs one pix process per project, and each has this limit of its own.
- The process reports when it has loaded the module and opened a small PDF, because the module loads PDFium only then. A failure before that is one of the parser and not of the PDF. The
  file is then read again by every refresh, and its diagnostic asks to run `pix parser add pdf`, which repairs the parser.
- `pix parser add pdf` reads a small PDF in the same way before it reports success.

### Text and pages

- The extracted text is Markdown. A line with a form feed separates two pages. Each page is split at its headings like a
  Markdown file, and a chunk never covers two pages.
- `document_texts` in `.pix/index.db` keeps this text. A query shows a result from there and does not need the PDF or the
  parser. Offsets, content hashes, context lines, and secret patterns work as for other files. A linked worktree reads
  the text of unchanged PDFs from its base index.
- `pix similar` compares a PDF as a whole, with the stored vectors of its chunks, and rejects lines of a PDF. It never extracts one.
- `pix doctor` reads a small PDF with the installed parser. This also finds a missing system library, whose name is in the reason.
- The writable connection uses `secure_delete`, which overwrites deleted rows. When the text of a PDF was deleted or replaced,
  pix also empties the write-ahead log, and the main checkout deletes the shared base index. A worktree that already uses a base keeps
  its unchanging copy until `pix reset` runs there. In a bare repository the shared base stays, as described in ADR-0028.
- The content hash in the manifest is that of the PDF bytes. A PDF with a new time but the same bytes is not extracted
  again, and neither is one that a new worktree takes over from its base.
- Results have an additional `page`, starting at 1. `startLine` and `endLine` stay required and count the lines of the
  extracted text, so the JSON of the CLI and MCP remains valid for existing clients. The output for humans shows the page
  instead of the lines.

### Files without text

- A PDF whose parser is missing has a `skipped-file` diagnostic that names the parser. It counts for `missingParsers` and
  the `ParsersMissing` warning like code without a parser. The next refresh after the installation reads it.
- Encrypted, damaged, and scanned PDFs, and those that crash the parser or reach a limit, get a
  `skipped-file` diagnostic with the reason. They stay in the manifest without chunks, so queries do not try them again until the
  file changes. `pix reset` forgets them.
- A busy machine can also be the reason for reaching a limit. These files have `hitLimit` in their diagnostic, and
  `pix index` reads them again. Queries do not, because each one would wait up to a minute.
- `maxFileBytes` (1 MiB) protects against generated text. The size of a PDF depends on its images, so PDFs have
  a limit of 100 MiB. A higher `maxFileBytes` raises it.

## Evidence

WSL2 with an NVIDIA GPU, Node 26, pinned version 2.26.0:

- 1,134 PDFs from the tests of PDF.js, many of them damaged on purpose, each in its own process: no crash, at most 2
  seconds, 20 with an error. A library in front of the C functions for connections, name lookups, and process starts
  recorded no call with text recognition off, and downloads from github.com with it on.
- A PDF of 10 MB with 3,000,000 separate words on one page took 6.7 GB in 50 seconds and did not finish. With the memory
  limit it ends after 5 seconds.
- The memory of the process depends on the number of pages per group. The C++ working draft with 2,134 pages took
  1,156 MB at once, 379 MB in groups of 200, and 254 MB in groups of 50, in about 12 seconds each.
  - Indexing on the same machine, with the embedding models already loaded and no cached vectors:

| Project                          | Pages | Chunks |  Time | Memory of pix | Memory of the PDF process | Query |
| -------------------------------- | ----: | -----: | ----: | ------------: | ------------------------: | ----: |
| 200 PDFs of one page             |   200 |    334 |   9 s |             - |                         - | 0.4 s |
| Two laws, two papers, one manual | 1,248 |  3,283 | 110 s |        501 MB |                    155 MB | 0.5 s |
| C++ working draft                | 2,134 |  5,801 | 160 s |        565 MB |                    230 MB | 0.5 s |
| One law, models on the CPU       |    51 |    189 |  13 s |             - |                         - |     - |

- `secure_delete` adds about 0.1 seconds to a refresh of the FastAPI repository, which has 18,013 chunks and no PDF: deleting
  all rows took 0.16 instead of 0.06 seconds, and writing them again 3 seconds in both cases (median of 6).
- A new linked worktree of the second project took 1.1 seconds and did not need the parser for the unchanged PDFs.
- 24 questions in German and English about five PDFs with 1,248 pages, searched together. The expected pages come from
  the text that another library (pypdf) finds on them. The first result was the right page for 17 questions, and
  the listed pages of the first five files contained it for 23.

## Alternatives

- **Firecrawl pdf-inspector and MarkItDown** scored lower on the 200 documents of the opendataloader benchmark: 0.865 and
  0.589, against 0.886 for LiteParse.
- **Keeping the text in the shared embedding cache** would save the extraction in other checkouts. That file belongs to
  the user, contains no source text (ADR-0027), and removes old entries, after which a query would have to extract
  again. The index is deleted with its project.
- **Extracting again for each query** takes seconds for a large PDF and needs the parser at query time.
- **Page numbers in `startLine` and `endLine`** need no new field, but an agent would read these lines of the file.
- **Loading the module into pix** saves about 50 ms per PDF, but a crash would end the MCP server.

## Consequences

- pix does not recognize text in images. A PDF with some scanned pages is searchable without them, and nothing names
  these pages.
- A page that LiteParse cannot read is left out without a notice, if other pages of the PDF have text.
- LiteParse leaves out lines that repeat at the top or bottom of the pages, also when only a number in them differs.
- `page` counts the pages of the file. Printed page numbers often differ.
- Migration 014 changes the schema version. As after every migration, a linked worktree builds its index again once,
  with the vectors from the cache.
- The index grows by the text of the PDFs.
- The parser joins the lines of a paragraph with spaces, so secret patterns miss a token that is wrapped over two lines.
  Ignoring all spaces would find it, but also match the prefix of a token followed by ordinary words.
- LiteParse needs glibc 2.30 on Linux, macOS 13, and the Visual C++ runtime on Windows. pix has run it only on Linux
  x64 so far.
- A new version of the parser needs a new `INDEX_CONTENT_VERSION`, because it can extract other text.
