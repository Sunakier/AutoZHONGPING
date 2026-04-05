import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import Fastify, { FastifyReply, FastifyRequest } from "fastify";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initializeDatabase } from "./db/init.js";
import { registerCertificateRoutes } from "./modules/certificates/routes.js";
import { registerExportXlsRoutes } from "./modules/exports/xls/routes.js";
import { registerExportZipRoutes } from "./modules/exports/zip/routes.js";
import { startRecognitionWorkerLoop } from "./modules/recognition/worker-runner.js";
import { registerRecognitionRoutes } from "./modules/recognition/routes.js";
import { registerSettingsRoutes } from "./modules/settings/routes.js";
import { registerUploadRoutes } from "./modules/uploads/routes.js";
import { runStartupSelfCheck } from "./startup-check.js";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";
const MAX_UPLOAD_FILE_SIZE = 20 * 1024 * 1024;
const RUN_WORKER_IN_BACKEND = process.env.RUN_WORKER_IN_BACKEND === "1";
const FRONTEND_DIST_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../frontend/dist"
);

const start = async (): Promise<void> => {
  await runStartupSelfCheck();
  await initializeDatabase();

  const app = Fastify({ logger: true });

  await app.register(multipart, {
    limits: {
      files: 20,
      fileSize: MAX_UPLOAD_FILE_SIZE
    }
  });

  app.get("/api/health", async () => {
    return {
      status: "ok"
    };
  });

  registerCertificateRoutes(app);
  registerUploadRoutes(app);
  registerRecognitionRoutes(app);
  registerSettingsRoutes(app);
  registerExportXlsRoutes(app);
  registerExportZipRoutes(app);

  if (RUN_WORKER_IN_BACKEND) {
    app.log.warn(
      "[backend] RUN_WORKER_IN_BACKEND=1, recognition worker loop will run in backend process"
    );
    startRecognitionWorkerLoop();
  }

  if (existsSync(FRONTEND_DIST_PATH)) {
    await app.register(fastifyStatic, {
      root: FRONTEND_DIST_PATH,
      prefix: "/"
    });

    const serveSpaIndex = async (_request: FastifyRequest, reply: FastifyReply) => {
      return reply.sendFile("index.html");
    };

    app.get("/upload", serveSpaIndex);
    app.get("/tasks", serveSpaIndex);
    app.get("/settings", serveSpaIndex);
    app.get("/exports", serveSpaIndex);
    app.get("/review/:id", serveSpaIndex);
  }

  await app.listen({ port: PORT, host: HOST });
};

start().catch((error) => {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: string }).code === "EADDRINUSE"
  ) {
    console.error(
      `[backend] listen failed: port ${PORT} is already in use. Stop the old process first, otherwise you will not see current backend logs.`
    );
    console.error("[backend] tip: on Windows run: netstat -ano | findstr :3000");
  }
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
