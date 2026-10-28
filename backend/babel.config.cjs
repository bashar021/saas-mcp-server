// Jest-only: `jose` ships pure ESM (no CommonJS build) as of v6. Node itself
// loads it fine via native require(esm) interop at actual runtime (verified:
// `node -e "require('jose')"` works), but Jest's own module system does not
// support that yet, so jose's compiled .js files specifically need an
// ESM->CJS transform just inside the test runner. See jest.config.cjs.
module.exports = {
  presets: [["@babel/preset-env", { targets: { node: "current" } }]],
};
