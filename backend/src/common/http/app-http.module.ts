import { HttpModule } from "@nestjs/axios";
import { Module } from "@nestjs/common";
import { loadEnvironment } from "../../config/environment";

@Module({
  imports: [
    HttpModule.registerAsync({
      useFactory: () => {
        const environment = loadEnvironment();
        return {
          timeout: environment.OUTBOUND_HTTP_TIMEOUT_MS,
          maxRedirects: 3,
          headers: { "User-Agent": `MCP-Server/${environment.APP_VERSION}` },
        };
      },
    }),
  ],
  exports: [HttpModule],
})
export class AppHttpModule {}
