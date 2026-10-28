import { Prisma } from "@prisma/client";
import { TENANT_SCOPED_MODELS } from "../src/tenant/tenant-scoped-models";

describe("tenant-scoped model registry", () => {
  it("only lists generated Prisma models with an organizationId field", () => {
    const models = new Map(
      Prisma.dmmf.datamodel.models.map((model) => [model.name, model]),
    );

    for (const name of TENANT_SCOPED_MODELS) {
      const model = models.get(name);
      expect(model).toBeDefined();
      expect(
        model?.fields.some((field) => field.name === "organizationId"),
      ).toBe(true);
    }
  });
});
