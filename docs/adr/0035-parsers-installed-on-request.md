# 0035: Users install the parsers they need

## Status

Accepted. Replaces the dependency on grammar packages in ADR-0014 and ADR-0016.

## Context

pix 1.6.0 takes 185 MB after `npm install`, almost all of it for the parsers of eight languages. The grammar
packages contain their generated C source and native modules for six systems. One system needs about a tenth of
that. Most projects also use only one or two of the languages.

npm cannot ask for a choice during installation.

## Decision

- The npm package contains the tree-sitter runtime and no grammars. They are dev dependencies for the tests.
- `pix parser` opens a menu in a terminal. `pix parser add`, `remove`, and `list` do the same for agents and
  scripts, with `--json`.
- pix downloads the grammar package from registry.npmjs.org, checks its pinned SHA-256, and keeps the native
  module for the current system and the license. `src/domain/parsers.ts` lists versions and hashes.
- Parsers belong to the user and not to a project, in `~/.cache/pix/parsers`. `PIX_PARSER_DIR` overrides it.
- pix never installs a parser on its own. A file without a parser that loads is split along lines and has no
  identifiers or imports. Its diagnostic names the parser. `pix index` and `pix status` report these files, and a query has a
  `ParsersMissing` warning when the index needs a parser for the first time.
- npm hides what a package prints during its installation, so pix itself says before the first use that parsers
  are missing: `pix init`, `pix --help`, the MCP server instructions, and a notice before the first index of a project.
- The next refresh after an installation splits only the files with such a diagnostic again. Removing a parser
  leaves indexed files as they are until they change. The chunk cache keeps both variants apart.

## Consequences

- `npm install` takes 7 MB, and all eight parsers together 13 MB more on Linux x64.
- After the update, existing users have no parsers until they run `pix parser`. Their index stays valid, but new
  and changed files are split along lines until then.
- A pix release with a new grammar version needs `pix parser add` again, because the version and the
  system are part of the directory name.
- Systems without a published native module have no parsers. Before, npm tried to compile them.
