# 0029: Project root and registry

## Status

Accepted

## Context

Pix treated the current directory as the project. Started in a subdirectory, it built a second index there. Other
projects could only be reached by their path. Issue #209 asks for a registry that finds the project of a path.

## Decision

- The project is the closest directory with a `.pix` config or index, at or above the start directory. The
  search ends at the Git checkout, so an index of a parent folder never covers a repository inside it. Without
  Git, only the start directory counts.
- The `.pix` folder decides, not the registry. A moved, copied, or deleted project needs no update.
- A new worktree has no `.pix` folder. There, the layout of the main checkout decides.
- `pix init` does not search. It creates a separate project inside another one.
- Every index refresh registers the project in a small file of its own. Parallel processes do not overwrite
  each other. The registry only serves `pix project list` and `--project NAME`.
- The name is the directory name until the user changes it. If several projects share a name, a single main
  checkout wins over its worktrees. Otherwise pix lists the paths instead of guessing.
- Inside a linked worktree, a name of the same repository means the project in this worktree. Otherwise a search
  would silently use the content of another branch. A path still reaches the main checkout.
- Query responses contain `root`, because the paths no longer have to start at the current directory.

## Consequences

- In a subdirectory of an indexed project, `pix index` now refreshes that project. Subdirectories with their own
  `.pix` folder keep it.
- The registry contains local paths and names, no project content.
- One MCP process still serves one project. Queries across several projects belong to #210.
