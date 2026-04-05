import { spawn } from "node:child_process";

const npmExecPath = process.env.npm_execpath;

if (!npmExecPath) {
  console.error("[start:backend:single] npm_execpath is missing.");
  process.exit(1);
}

const child = spawn(
  process.execPath,
  [npmExecPath, "run", "start", "--workspace", "backend"],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      RUN_WORKER_IN_BACKEND: "1"
    }
  }
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }

  process.exit(code ?? 0);
});
