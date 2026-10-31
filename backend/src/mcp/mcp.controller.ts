import {
  All,
  Controller,
  Req,
  Res,
  Version,
  VERSION_NEUTRAL,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { McpServer, fromJsonSchema } from "@modelcontextprotocol/server";
import {
  NodeStreamableHTTPServerTransport,
  hostHeaderValidation,
  originValidation,
} from "@modelcontextprotocol/node";
import { loadEnvironment } from "../config/environment";
import { ToolService } from "../tools/tool.service";

@Controller()
export class McpController {
  constructor(private readonly tools: ToolService) {}

  @All("mcp")
  @Version(VERSION_NEUTRAL)
  async handle(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const environment = loadEnvironment();
    const issuerHost = new URL(environment.JWT_ISSUER).hostname;
    const allowedHosts = new Set(
      [...environment.ALLOWED_HOSTS.split(","), issuerHost]
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean),
    );
    const validateHost = hostHeaderValidation([...allowedHosts]);
    const validateOrigin = originValidation(
      environment.CORS_ORIGINS.map((origin) => new URL(origin).hostname),
    );
    if (
      !validateHost(request, response) ||
      !validateOrigin(request, response)
    ) {
      return;
    }

    const server = new McpServer({
      name: "project-sandy",
      version: environment.APP_VERSION,
    });
    const abortController = new AbortController();
    const onResponseClose = () => {
      if (!response.writableEnded) abortController.abort();
    };
    response.on("close", onResponseClose);

    try {
      const published = await this.tools.listPublished();
      for (const tool of published) {
        const activeVersion = tool.publications[0]?.version;
        if (!activeVersion) continue;
        server.registerTool(
          tool.normalizedName,
          {
            title: tool.name,
            description: tool.description,
            inputSchema: fromJsonSchema(
              activeVersion.inputSchema as Parameters<typeof fromJsonSchema>[0],
            ),
          },
          async (input) => {
            try {
              const result = await this.tools.executePublished(
                tool.normalizedName,
                input,
                abortController.signal,
              );
              return {
                content: [
                  {
                    type: "text" as const,
                    text: JSON.stringify(result),
                  },
                ],
              };
            } catch {
              return {
                content: [
                  { type: "text" as const, text: "Tool execution failed" },
                ],
                isError: true,
              };
            }
          },
        );
      }

      const transport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      await transport.handleRequest(request, response, request.body);
    } finally {
      response.off("close", onResponseClose);
      await server.close();
    }
  }
}
