import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "Personal Assistant",
  identifier: "com.yeisme.personal-assistant",
  version: "0.1.0",
  urlSchemes: ["lares"],
  devUrl: "http://127.0.0.1:4188",
  devCommand: "bun run --cwd ../apps/web dev",
  buildCommand: "node build.mjs --prepare",
  out: "build",
});
