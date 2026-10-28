// postgresql-17-standardization-plan.md section 25/28: these specs connect to
// a real PostgreSQL 17 instance (CI's postgres service, or a local one via
// DATABASE_URL). Run with `npm run test:integration`, never from `npm test`.
module.exports = {
  moduleFileExtensions: ["js", "json", "ts"],
  rootDir: ".",
  testEnvironment: "node",
  testMatch: ["<rootDir>/test/**/*.integration.spec.ts"],
  // See jest.config.cjs for why jose/openid-client/oauth4webapi need
  // babel-jest here too.
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.json" }],
    "node_modules/(jose|openid-client|oauth4webapi)/.+\\.js$": "babel-jest",
  },
  transformIgnorePatterns: [
    "/node_modules/(?!(jose|openid-client|oauth4webapi)/)",
  ],
};
