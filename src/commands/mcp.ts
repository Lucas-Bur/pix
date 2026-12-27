import { Effect, Layer } from "effect"
import { Command } from "effect/cli"

/** CLI command that runs the host-managed MCP stdio server until stdin closes. */
export const mcpCommand = Command.make("mcp", {}, () =>
  Effect.promise(() => import("../layers/mcp-layer.js")).pipe(
    Effect.flatMap((module) => Layer.launch(module.default)),
  ),
).pipe(
  Command.withDescription(
    "Run the MCP server for a coding agent over standard input and output. The agent starts this command itself, so add it to the configuration of the agent. It searches the project of the directory it starts in",
  ),
  Command.withShortDescription("Run the MCP server over stdio"),
  Command.withExamples([
    {
      command: "claude mcp add --scope project pix -- pix mcp",
      description: "Add pix to Claude Code for the current project",
    },
    {
      command: "pix mcp -C ../api",
      description: "Serve another project than the current directory",
    },
  ]),
)
