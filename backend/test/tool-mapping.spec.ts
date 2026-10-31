import {
  renderBackendRequest,
  renderToolResponse,
} from "../src/tools/tool-mapping";

describe("tool request and response mapping", () => {
  it("maps only validated input paths and encodes path values", () => {
    expect(
      renderBackendRequest(
        {
          method: "POST",
          path: "/v1/users/{{input.userId}}",
          body: { query: { $from: "input.query" } },
        },
        { userId: "a/b", query: "hello" },
      ),
    ).toEqual({
      method: "POST",
      path: "/v1/users/a%2Fb",
      body: { query: "hello" },
    });
  });

  it("projects response mappings and rejects input references in responses", () => {
    expect(
      renderToolResponse(
        { result: { $from: "response.data.value" } },
        { data: { value: "ok", secret: "hidden" } },
      ),
    ).toEqual({ result: "ok" });
    expect(() =>
      renderToolResponse({ result: { $from: "input.value" } }, { value: "x" }),
    ).toThrow("Tool mapping can only read response fields");
  });
});
