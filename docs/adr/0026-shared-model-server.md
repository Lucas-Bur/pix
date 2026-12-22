# 0026: Shared background model server

## Status

Accepted

## Context

A CLI query spent most of its time starting llama-server. Every MCP process also loaded its own copy of
each model. Issue #209 proposes one global pix process that owns stores, models, and servers and answers
queries for all projects.

## Decision

- A background process owns only the llama-server processes. Indexing, SQLite, and search stay in the
  process that runs the command.
- The first client starts it detached. It creates `server-<version>.json` exclusively, so concurrent starts
  leave one server.
- A client leases a model by keeping an HTTP connection open. The operating system closes the connection
  when a client crashes, so no lease can leak.
- An unused model is unloaded after ten minutes. The process ends when no model is left.
- If the server cannot run, the client starts its own llama-server as before.

## Evidence

WSL2 with an NVIDIA GPU, a project with 810 chunks, unchanged index:

| Command                                          | Own servers | Shared server |
| ------------------------------------------------ | ----------: | ------------: |
| Query                                            |       2.0 s |         0.5 s |
| Query with reranker                              |       2.7 s |         0.9 s |
| Query while two other projects are being indexed |           - |         0.6 s |

Of the remaining 0.5 s, Node.js and the pix modules take most of the time.

## Alternatives

- **A process that also answers queries** would save part of the remaining 0.5 s. Adapters, native
  libraries, and child processes resolve files against the working directory, so one process could not serve
  several projects without rebuilding all of them.
- **A detached llama-server without a supervisor** can unload its model when idle, but does not exit.

## Consequences

- A model stays in GPU memory for up to ten minutes after the last command.
- If the background process is killed with SIGKILL, its llama-server processes stay behind. The same
  happened before to a killed CLI or MCP process, and MCP hosts killing pix no longer cause it.
- An MCP process does not reconnect after `pix server stop`. It has to be restarted.
- Project registry, shared embedding cache, and the overlay for worktrees from #209 stay open. They
  do not depend on this process.
