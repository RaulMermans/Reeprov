#!/usr/bin/env tsx
/**
 * Reeprov Mode-Aware Launcher.
 *
 * Enforces operating mode constraints, loopback privacy guarantees,
 * and instance credential policies before launching the Next.js Studio server.
 *
 * Operating Modes:
 *   - personal_local (default): Bound to loopback interface (127.0.0.1 or ::1). Exposing public host fails startup.
 *   - self_hosted: Requires REEPROV_ACCESS_KEY. Exits if missing.
 *   - headless_ci: Studio optional, loopback default with configurable host binding.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { getOperatingMode, isLoopbackAddress, validateHostBinding, type OperatingMode } from "../lib/auth/operatingMode";

// One definition for the launcher and the server, so they cannot disagree on what is local.
export { getOperatingMode, isLoopbackAddress, validateHostBinding, type OperatingMode };
export const resolveLauncherMode = getOperatingMode;

export interface LauncherConfig {
  mode: OperatingMode;
  host: string;
  port: number;
  isDev: boolean;
  extraArgs: string[];
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
  logs: string[];
}

/**
 * Resolves requested host binding from environment.
 * Defaults to 127.0.0.1 for personal_local and headless_ci, 0.0.0.0 for self_hosted.
 */
export function resolveLauncherHost(
  mode: OperatingMode,
  env: NodeJS.ProcessEnv = process.env
): string {
  const host = env.REEPROV_HOST || env.AGENTPULSE_HOST;
  if (host?.trim()) {
    return host.trim();
  }
  if (mode === "self_hosted") {
    return "0.0.0.0";
  }
  return "127.0.0.1";
}

/**
 * Resolves target port from REEPROV_PORT or PORT, defaulting to 3000.
 */
export function resolveLauncherPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.REEPROV_PORT || env.AGENTPULSE_PORT || env.PORT || "3000";
  const parsed = parseInt(raw, 10);
  if (isNaN(parsed) || parsed <= 0 || parsed > 65535) {
    return 3000;
  }
  return parsed;
}

/**
 * Resolves full launcher configuration.
 */
export function resolveLauncherConfig(
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = process.argv.slice(2)
): LauncherConfig {
  const mode = resolveLauncherMode(env);
  const host = resolveLauncherHost(mode, env);
  const port = resolveLauncherPort(env);
  const isDev = argv.includes("--dev") || argv.includes("dev");
  const extraArgs = argv.filter((a) => a !== "--dev" && a !== "dev");

  return {
    mode,
    host,
    port,
    isDev,
    extraArgs,
  };
}

/**
 * Validates the launcher configuration against operating mode rules.
 * Fails before startup if policy is violated.
 */
export function validateLauncherConfig(
  config: LauncherConfig,
  env: NodeJS.ProcessEnv = process.env
): ValidationResult {
  const logs: string[] = [];

  // 1. Enforce host binding policy
  const bindingCheck = validateHostBinding(config.host, config.mode);
  if (!bindingCheck.valid) {
    return {
      valid: false,
      error: `Invalid host binding: ${bindingCheck.reason}`,
      logs,
    };
  }

  // 2. Enforce self_hosted access key requirement
  if (config.mode === "self_hosted") {
    const accessKey = (env.REEPROV_ACCESS_KEY || env.AGENTPULSE_ACCESS_KEY)?.trim();
    if (!accessKey) {
      return {
        valid: false,
        error:
          "PRIVATE_SELF_HOSTED mode requires REEPROV_ACCESS_KEY. Set this environment variable before starting.",
        logs,
      };
    }
    // One key guards everything and nothing slows guesses down, so its length is the protection.
    if (accessKey.length < 24) {
      logs.push(`[Reeprov] WARNING: REEPROV_ACCESS_KEY has ${accessKey.length} characters and could be guessed. Use a random one, such as from \`openssl rand -hex 32\`.`);
    }
  }

  // 3. Mode-specific notices
  if (config.mode === "headless_ci") {
    logs.push(
      "HEADLESS_CI mode: Studio available but not required. CLI evals, comparisons, and regression gates can run via API."
    );
  }

  logs.push(`[Reeprov] Operating Mode: ${config.mode}`);
  logs.push(`[Reeprov] Bound address: http://${config.host}:${config.port}`);
  logs.push(`[Reeprov] Launching Next.js in ${config.isDev ? "development" : "production"} mode`);

  return {
    valid: true,
    logs,
  };
}

/** Where Reeprov is installed: this repository, or `node_modules/reeprov` of whoever installed the package. */
const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** The Next.js command line that this installation of Reeprov depends on. */
export function resolveNextExecutable(from: string = packageRoot): string {
  return createRequire(resolve(from, "package.json")).resolve("next/dist/bin/next");
}

/** The server runs in the package's directory, so paths that were given relative to the caller's are made absolute. */
function absolutePaths(env: NodeJS.ProcessEnv): Record<string, string> {
  const names = ["REEPROV_HOME", "REEPROV_STORE_DIR", "AGENTPULSE_HOME", "AGENTPULSE_STORE_DIR"];
  return Object.fromEntries(names.filter((name) => env[name]).map((name) => [name, resolve(env[name]!)]));
}

/**
 * Main launcher entry point.
 */
export async function runLauncher(options?: {
  isDev?: boolean;
  argv?: string[];
  exitOnError?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<ChildProcess | undefined> {
  const env = options?.env ?? process.env;
  const argv = options?.argv ?? process.argv.slice(2);
  const exitOnError = options?.exitOnError ?? true;

  const config = resolveLauncherConfig(env, argv);
  if (options?.isDev !== undefined) {
    config.isDev = options.isDev;
  }

  const validation = validateLauncherConfig(config, env);

  for (const log of validation.logs) {
    console.log(log);
  }

  if (!validation.valid) {
    console.error(validation.error);
    if (exitOnError) {
      process.exit(1);
    }
    throw new Error(validation.error);
  }

  // A local `next build` does not copy public/ and .next/static into the
  // standalone directory. Docker does that explicitly; everything else uses
  // `next start` unless a packaged standalone runtime is requested.
  const standaloneServer = resolve(packageRoot, ".next/standalone/server.js");
  const standalone = !config.isDev && env.REEPROV_USE_STANDALONE === "true" && existsSync(standaloneServer);
  if (!standalone && !config.isDev && !existsSync(resolve(packageRoot, ".next/BUILD_ID"))) {
    const error = `There is no production build in ${packageRoot}. Run "npm run build" there first.`;
    console.error(error);
    if (exitOnError) process.exit(1);
    throw new Error(error);
  }
  const command = standalone
    ? [standaloneServer]
    : [resolveNextExecutable(), config.isDev ? "dev" : "start", "-H", config.host, "-p", String(config.port), ...config.extraArgs];
  console.log(`[Reeprov] Starting: ${process.execPath} ${command.join(" ")}`);

  const child = spawn(process.execPath, command, {
    cwd: packageRoot,
    stdio: "inherit",
    env: {
      ...env,
      ...absolutePaths(env),
      REEPROV_MODE: config.mode,
      REEPROV_HOST: config.host,
      AGENTPULSE_MODE: config.mode,
      AGENTPULSE_HOST: config.host,
      HOSTNAME: config.host,
      PORT: String(config.port),
    },
  });

  child.on("error", (err) => {
    console.error(`[Reeprov] The server could not be started: ${err.message}`);
    if (exitOnError) {
      process.exit(1);
    }
  });

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else if (exitOnError) {
      process.exit(code ?? 0);
    }
  });

  const forwardSignal = (sig: NodeJS.Signals) => {
    if (child && !child.killed) {
      child.kill(sig);
    }
  };

  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));

  return child;
}
