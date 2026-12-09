import { basename, dirname } from "node:path";
import { build as esbuild } from "esbuild";
import { build as vite } from "vite";

export async function bundleHooks(entry: string, bundler: "esbuild" | "vite", outFile: string): Promise<void> {
  if (bundler === "esbuild") {
    await esbuild({
      entryPoints: [entry],
      bundle: true,
      format: "cjs",
      target: "es2015",
      platform: "neutral",
      outfile: outFile,
      logLevel: "warning",
    });
    return;
  }
  await vite({
    configFile: false,
    logLevel: "warn",
    build: {
      target: "es2017",
      outDir: dirname(outFile),
      emptyOutDir: false,
      minify: false,
      lib: { entry, formats: ["cjs"], fileName: () => basename(outFile) },
    },
  });
}
