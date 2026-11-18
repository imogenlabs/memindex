import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { treeSitterBinaryName } from "./tree-sitter-bin-name.js";
import { pinnedTreeSitterExecutableSha256 } from "./tree-sitter-cli-checksums.js";
import { removeTree } from '../../shared/safe-remove.js';

const TREE_SITTER_VERSION_TIMEOUT_MS = 10_000;

export const TREE_SITTER_CLI_CANNOT_RUN = "cannot run on this system";

function treeSitterCliPackageDir(pluginRoot: string): string {
  return join(pluginRoot, "node_modules", "tree-sitter-cli");
}

export function treeSitterCliBinaryPath(pluginRoot: string): string {
  return join(treeSitterCliPackageDir(pluginRoot), treeSitterBinaryName());
}

async function answersTreeSitterVersion(executablePath: string): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const child = execFile(executablePath, ["--version"], {
      encoding: "utf-8",
      timeout: TREE_SITTER_VERSION_TIMEOUT_MS,
      windowsHide: true,
    }, (error, stdout) => {
      resolve(!error && /^tree-sitter \d+\.\d+\.\d+(?:\s|$)/.test((stdout ?? "").trim()));
    });
    child.stdin?.end();
  });
}

export async function isTreeSitterCliBinaryUsable(pluginRoot: string): Promise<boolean> {
  return await answersTreeSitterVersion(treeSitterCliBinaryPath(pluginRoot));
}

function runInstallScript(
  installScript: string,
  workingDirectory: string,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [installScript], {
      cwd: workingDirectory,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout, stderr }));
        return;
      }
      resolve({ stdout, stderr });
    });
    child.stdin?.end();
  });
}

function sha256OfFile(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export async function ensureTreeSitterCliBinary(
  pluginRoot: string,
  installTimeoutMs: number,
  pinnedSha256ForVersion: (version: string) => string | undefined = pinnedTreeSitterExecutableSha256,
): Promise<void> {
  const cliDir = treeSitterCliPackageDir(pluginRoot);
  if (existsSync(cliDir) && !statSync(cliDir).isDirectory()) {
    throw new Error(`tree-sitter-cli package path is not a directory: ${cliDir}`);
  }
  if (await isTreeSitterCliBinaryUsable(pluginRoot)) return;

  const installScript = join(cliDir, "install.js");
  if (!existsSync(installScript)) {
    throw new Error(`tree-sitter-cli install script not found: ${installScript}`);
  }
  const version = String((JSON.parse(readFileSync(join(cliDir, "package.json"), "utf-8")) as { version?: unknown }).version);
  const pinnedSha256 = pinnedSha256ForVersion(version);
  if (!pinnedSha256) {
    throw new Error(
      `No SHA-256 is pinned for the tree-sitter ${version} executable on ${process.platform}-${process.arch}, `
      + "so it is not downloaded (src/services/smart-file-read/tree-sitter-cli-checksums.ts)",
    );
  }

  const stagingDir = mkdtempSync(join(cliDir, ".provision-"));
  try {
    const installOutput = await runInstallScript(installScript, stagingDir, installTimeoutMs);
    const stagedExecutable = join(stagingDir, treeSitterBinaryName());
    const downloadedSha256 = existsSync(stagedExecutable) ? sha256OfFile(stagedExecutable) : "(no file)";
    if (downloadedSha256 !== pinnedSha256) {
      throw Object.assign(
        new Error(`The downloaded tree-sitter ${version} executable has SHA-256 ${downloadedSha256}, not the pinned ${pinnedSha256}; it was not run`),
        installOutput,
      );
    }
    if (!(await answersTreeSitterVersion(stagedExecutable))) {
      throw Object.assign(
        new Error(`The downloaded tree-sitter ${version} executable matches the pinned SHA-256 but ${TREE_SITTER_CLI_CANNOT_RUN}; it was not moved to ${treeSitterCliBinaryPath(pluginRoot)}`),
        installOutput,
      );
    }
    renameSync(stagedExecutable, treeSitterCliBinaryPath(pluginRoot));
  } finally {
    removeTree(stagingDir, dirname(stagingDir));
  }
}
