module.exports = {
  collectCoverageFrom: ["src/**/*.ts", "!src/main.ts"],
  coverageDirectory: "coverage",
  moduleFileExtensions: ["js", "json", "ts"],
  rootDir: ".",
  testEnvironment: "node",
  testMatch: ["<rootDir>/test/**/*.spec.ts"],
  // postgresql-17-standardization-plan.md section 25/28: integration specs
  // (*.integration.spec.ts) need a real PostgreSQL 17 instance and run only
  // via `npm run test:integration` (jest.integration.config.cjs) in CI, so
  // `npm test`/`test:ci` stay fast and DB-less for local development.
  testPathIgnorePatterns: ["<rootDir>/test/.*\\.integration\\.spec\\.ts$"],
  // AUTH plan sections 5-7: `jose` (v6) ships pure ESM with no CommonJS
  // build. Node's own require() loads it fine at real runtime; Jest's module
  // system does not, so its compiled output needs babel-jest's CJS transform
  // specifically (see babel.config.cjs) — everything else still goes through
  // ts-jest, untouched. authentication-methods-plan.md section 5: `openid-client`
  // (v6) has the exact same pure-ESM-only situation, and so does its own
  // dependency `oauth4webapi`; same transform applies to both.
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.json" }],
    "node_modules/(jose|openid-client|oauth4webapi)/.+\\.js$": "babel-jest",
  },
  transformIgnorePatterns: [
    "/node_modules/(?!(jose|openid-client|oauth4webapi)/)",
  ],
};
