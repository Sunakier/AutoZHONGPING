import { FastifyInstance } from "fastify";
import {
  enqueueRecognitionJob,
  RecognizeJobValidationError
} from "./service.js";

type RecognizeJobBody = {
  certificateId?: string;
  idempotencyKey?: string;
};

export const registerRecognitionRoutes = (app: FastifyInstance): void => {
  app.post<{ Body: RecognizeJobBody }>("/api/jobs/recognize", async (request, reply) => {
    const certificateId = request.body?.certificateId?.trim();
    const idempotencyKey = request.body?.idempotencyKey?.trim();
    if (!certificateId) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: "certificateId is required"
      });
    }

    try {
      const queued = enqueueRecognitionJob(certificateId, idempotencyKey);
      return reply.status(202).send(queued);
    } catch (error) {
      if (error instanceof RecognizeJobValidationError) {
        const statusCode =
          error.code === "CERTIFICATE_NOT_FOUND"
            ? 404
            : error.code === "INVALID_CERTIFICATE_STATUS"
              ? 409
              : error.code === "INVALID_IDEMPOTENCY_KEY"
                ? 400
              : 400;

        return reply.status(statusCode).send({
          code: error.code,
          message: error.message
        });
      }

      throw error;
    }
  });
};
