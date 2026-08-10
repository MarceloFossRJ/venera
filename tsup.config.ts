import { defineConfig } from "tsup";

// The banner puts the shebang on the bundled artifact. Source keeps none, so
// `node src/cli.ts` and the built `dist/cli.js` both stay valid entry points.
export default defineConfig({
  entry: ["src/cli.ts"],
  format: ["esm"],
  target: "node26",
  platform: "node",
  clean: true,
  banner: { js: "#!/usr/bin/env node" },
});
