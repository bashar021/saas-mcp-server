import { Prisma } from "@prisma/client";

// Pulled directly from the generated DMMF, exercising the exact introspection
// the extension itself uses — no live database connection required (DMMF is
// static metadata bundled in the generated client).
describe("soft-delete model introspection", () => {
  it("identifies User and Organization as soft-delete models", () => {
    const models = Prisma.dmmf.datamodel.models
      .filter((model) =>
        model.fields.some((field) => field.name === "deletedAt"),
      )
      .map((model) => model.name);

    expect(models).toContain("User");
    expect(models).toContain("Organization");
  });

  it("does not treat hard-delete models as soft-delete", () => {
    const models = Prisma.dmmf.datamodel.models
      .filter((model) =>
        model.fields.some((field) => field.name === "deletedAt"),
      )
      .map((model) => model.name);

    expect(models).not.toContain("Session");
    expect(models).not.toContain("Membership");
    expect(models).not.toContain("PasswordHistory");
  });
});
