import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { z } from "zod"
import type { ControlActionV1 } from "@daw-browser/control"
import { createControlMcpServer, type ControlService } from "./index"

type ToolArguments = { version?: "v1"; projectId?: string; expectedRevision?: number; idempotencyKey?: string; actions?: ControlActionV1[] }

export type McpTranscriptStep = { tool: string; arguments: z.infer<ReturnType<typeof z.json>>; result: z.infer<ReturnType<typeof z.json>> }

const toolResponseSchema = z.object({ result: z.object({ isError: z.boolean().optional(), structuredContent: z.json().optional(), content: z.json().optional() }) })

/**
 * Drives a control service through the MCP server over its streamable HTTP transport, the way an agent client does,
 * and keeps every call and result so the run can be saved as a repeatable transcript.
 */
export const createMcpTranscript = (service: ControlService) => {
  const steps: McpTranscriptStep[] = []

  const call = async (tool: string, args: ToolArguments) => {
    const server = createControlMcpServer(service, { authorize: () => true })
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    const wireArguments = z.json().parse(JSON.parse(JSON.stringify(args)))

    try {
      await server.connect(transport)

      const response = await transport.handleRequest(new Request("https://control.example/api/mcp", {
        method: "POST",
        headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: steps.length + 1, method: "tools/call", params: { name: tool, arguments: wireArguments } }),
      }))

      const { result } = toolResponseSchema.parse(await response.json())
      const output = z.json().parse(result.isError ? result.content : result.structuredContent)
      steps.push({ tool, arguments: wireArguments, result: output })

      return { failed: result.isError === true, output }
    } finally {
      await transport.close()
    }
  }

  return { call, steps }
}
