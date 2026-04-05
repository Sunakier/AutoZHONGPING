import sharp from "sharp";
import { writeFile } from "node:fs/promises";

export const PREPROCESS_VERSION = "v4";

const MAX_LONG_EDGE_PX = 2200;
const TARGET_JPEG_BYTES = 900 * 1024;
const SMALL_IMAGE_THRESHOLD_BYTES = 600 * 1024;
const JPEG_QUALITY_CANDIDATES = [95, 90, 88, 82, 76, 70, 64] as const;

const buildNormalizePipeline = (inputBuffer: Buffer) => {
  return sharp(inputBuffer)
    .rotate()
    .resize({
      width: MAX_LONG_EDGE_PX,
      height: MAX_LONG_EDGE_PX,
      fit: "inside",
      withoutEnlargement: true
    })
    .sharpen();
};

const buildEnhancedPipeline = (inputBuffer: Buffer) => {
  return buildNormalizePipeline(inputBuffer)
    .modulate({ brightness: 1.06 })
    .linear(1.08, -3);
};

const encodeJpegCandidate = async (
  inputBuffer: Buffer,
  quality: number,
  mode: "enhanced" | "compact"
): Promise<Buffer> => {
  const pipeline = mode === "enhanced" ? buildEnhancedPipeline(inputBuffer) : buildNormalizePipeline(inputBuffer);
  return pipeline
    .jpeg({
      quality,
      mozjpeg: true,
      progressive: true,
      chromaSubsampling: quality >= 82 ? "4:4:4" : "4:2:0"
    })
    .toBuffer();
};

export const preprocessToJpeg = async (
  inputBuffer: Buffer,
  outputPath: string
): Promise<{ processedSizeBytes: number; compressed: boolean }> => {
  const inputSize = inputBuffer.byteLength;
  let selectedBuffer: Buffer | null = null;
  let bestSmallerCandidate: Buffer | null = null;
  let bestOverallCandidate: Buffer | null = null;

  for (const quality of JPEG_QUALITY_CANDIDATES) {
    const candidate = await encodeJpegCandidate(inputBuffer, quality, "enhanced");

    if (!bestOverallCandidate || candidate.byteLength < bestOverallCandidate.byteLength) {
      bestOverallCandidate = candidate;
    }

    if (candidate.byteLength <= inputSize) {
      if (!bestSmallerCandidate) {
        bestSmallerCandidate = candidate;
      }

      if (inputSize > SMALL_IMAGE_THRESHOLD_BYTES && candidate.byteLength <= TARGET_JPEG_BYTES) {
        selectedBuffer = candidate;
        break;
      }
    }

    if (!selectedBuffer && inputSize <= SMALL_IMAGE_THRESHOLD_BYTES && candidate.byteLength <= inputSize) {
      selectedBuffer = candidate;
      break;
    }
  }

  if (!selectedBuffer) {
    selectedBuffer = bestSmallerCandidate ?? bestOverallCandidate;
  }

  if (!selectedBuffer || selectedBuffer.byteLength > inputSize) {
    for (const quality of JPEG_QUALITY_CANDIDATES) {
      const compactCandidate = await encodeJpegCandidate(inputBuffer, quality, "compact");
      if (!bestOverallCandidate || compactCandidate.byteLength < bestOverallCandidate.byteLength) {
        bestOverallCandidate = compactCandidate;
      }

      if (compactCandidate.byteLength <= inputSize) {
        selectedBuffer = compactCandidate;
        break;
      }
    }

    if (!selectedBuffer) {
      selectedBuffer = bestSmallerCandidate ?? bestOverallCandidate;
    }
  }

  if (!selectedBuffer) {
    selectedBuffer = await buildNormalizePipeline(inputBuffer)
      .jpeg({ quality: 82, mozjpeg: true, progressive: true, chromaSubsampling: "4:4:4" })
      .toBuffer();
  }

  const compressed = selectedBuffer.byteLength < inputSize;

  await writeFile(outputPath, selectedBuffer, { flag: "wx" });
  return {
    processedSizeBytes: selectedBuffer.byteLength,
    compressed
  };
};
