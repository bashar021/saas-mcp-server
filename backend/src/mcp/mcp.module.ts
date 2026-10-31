import { Module } from "@nestjs/common";
import { ToolModule } from "../tools/tool.module";
import { McpController } from "./mcp.controller";

@Module({
  imports: [ToolModule],
  controllers: [McpController],
})
export class McpModule {}
