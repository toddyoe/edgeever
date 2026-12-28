import {
  EditableTextError,
  MAX_EDITABLE_TEXT_BYTES,
  decodeEditableText,
  type Resource,
} from "@edgeever/shared";
import type { AppContext, AuditActor } from "./api-context";
import { AppError } from "./app-error";
import { createSha256Hasher } from "./hash-utils";
import { assertInstanceUploadAllowed } from "./instance-policy";
import { resolveObjectStorage } from "./object-storage";
import {
  MAX_ATTACHMENT_UPLOAD_BYTES,
  mapResource,
  replaceResourceContent,
  type ResourceRow,
} from "./resource-service";
import {
  commitResourceContentReplacement,
  planResourceContentReplacement,
} from "./resource-content-replacement";

export type EditableTextStreamInput = {
  body: ReadableStream<Uint8Array>;
  byteSize: number;
};

type EditableTextStreamResult =
  | { status: "ok"; sha256: string; byteSize: number }
  | { status: "invalid"; error: unknown }
  | { status: "cancelled" };

const binaryTextError = (message = "Binary files cannot be edited as text.") =>
  new EditableTextError("editable_text_binary", message, 415);

const contentLengthMismatch = () =>
  new AppError("content_length_mismatch", "Request body size does not match Content-Length.", 400);

/** Validates and hashes an editable UTF-8 body in one backpressured pass. */
export const createEditableTextStream = (
  body: ReadableStream<Uint8Array>,
  options: { expectedByteSize?: number; maxBytes?: number } = {},
): { stream: ReadableStream<Uint8Array>; result: Promise<EditableTextStreamResult> } => {
  const maxBytes = options.maxBytes ?? MAX_EDITABLE_TEXT_BYTES;
  const expectedByteSize = options.expectedByteSize;
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const hasher = createSha256Hasher();
  let byteSize = 0;
  let settled = false;
  let settleResult: (result: EditableTextStreamResult) => void = () => undefined;
  const result = new Promise<EditableTextStreamResult>((resolve) => {
    settleResult = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
  });

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          try {
            decoder.decode();
          } catch {
            throw binaryTextError("Editable text must use UTF-8 encoding.");
          }
          if (expectedByteSize !== undefined && byteSize !== expectedByteSize) {
            throw contentLengthMismatch();
          }
          const sha256 = await hasher.digest();
          settleResult({ status: "ok", sha256, byteSize });
          controller.close();
          return;
        }

        const chunk = next.value;
        const nextByteSize = byteSize + chunk.byteLength;
        if (nextByteSize > maxBytes) {
          throw new EditableTextError(
            "editable_text_too_large",
            "Editable text cannot exceed 64 MiB.",
            413,
          );
        }
        if (expectedByteSize !== undefined && nextByteSize > expectedByteSize) {
          throw contentLengthMismatch();
        }
        if (chunk.includes(0)) throw binaryTextError();
        try {
          decoder.decode(chunk, { stream: true });
        } catch {
          throw binaryTextError("Editable text must use UTF-8 encoding.");
        }
        await hasher.update(chunk);
        byteSize = nextByteSize;
        controller.enqueue(chunk);
      } catch (error) {
        await reader.cancel(error).catch(() => undefined);
        settleResult({ status: "invalid", error });
        try {
          controller.error(error);
        } catch {
          // The consumer may have cancelled while the source was still pending.
        }
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
      settleResult({ status: "cancelled" });
    },
  }, { highWaterMark: 0 });

  return { stream, result };
};

export const saveEditableResourceContentStream = async (
  context: AppContext,
  current: ResourceRow,
  expectedContentHash: string,
  actor: AuditActor,
  input: EditableTextStreamInput,
): Promise<Resource> => {
  if (!current.sha256 || current.sha256 !== expectedContentHash) {
    throw new AppError("resource_conflict", "The resource changed after it was read.", 409);
  }
  if (input.byteSize > MAX_EDITABLE_TEXT_BYTES) {
    throw new EditableTextError("editable_text_too_large", "Editable text cannot exceed 64 MiB.", 413);
  }

  const source = await resolveObjectStorage(context.env, current.storage_config_id);
  const putStream = source.store.putStream?.bind(source.store);
  if (!putStream) {
    const bytes = new Uint8Array(await new Response(input.body).arrayBuffer());
    decodeEditableText(bytes, current.filename, current.mime_type);
    return replaceResourceContent(context, {
      resourceId: current.id,
      expectedContentHash,
      filename: current.filename || current.id,
      preserveFilename: true,
      mimeType: current.mime_type || "text/plain",
      bytes,
      actor,
      allowEmptyContent: true,
    });
  }

  await assertInstanceUploadAllowed(
    context.env,
    input.byteSize,
    MAX_ATTACHMENT_UPLOAD_BYTES,
    Math.max(0, input.byteSize - current.byte_size),
  );

  const target = planResourceContentReplacement(current, {
    filename: current.filename || current.id,
    preserveFilename: true,
    mimeType: current.mime_type || "text/plain",
  });
  const validated = createEditableTextStream(input.body, { expectedByteSize: input.byteSize });
  let candidateUploaded = false;
  try {
    const upload = putStream(
      target.nextObjectKey,
      validated.stream,
      input.byteSize,
      target.putOptions,
    ).then(
      (value) => ({ status: "ok" as const, value }),
      (error) => ({ status: "error" as const, error }),
    );
    const [uploadResult, validationResult] = await Promise.all([upload, validated.result]);
    if (validationResult.status === "invalid") throw validationResult.error;
    if (uploadResult.status === "error") throw uploadResult.error;
    if (validationResult.status === "cancelled") {
      throw new Error("Editable text upload was cancelled.");
    }
    candidateUploaded = true;

    if (validationResult.sha256 === current.sha256) {
      await source.store.delete(target.nextObjectKey).catch(() => undefined);
      return mapResource(current);
    }

    const updated = await commitResourceContentReplacement({
      context,
      current,
      expectedContentHash,
      target,
      contentHash: validationResult.sha256,
      byteSize: validationResult.byteSize,
      actor,
      store: source.store,
    });
    return mapResource(updated);
  } catch (error) {
    if (!candidateUploaded) await source.store.delete(target.nextObjectKey).catch(() => undefined);
    throw error;
  }
};
