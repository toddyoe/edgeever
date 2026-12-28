import type {
  BlobObjectAdapter,
  BlobStoreAdapter,
  DatabaseAdapter,
  StorageAdapter,
} from "./storage-contract";

// Compile-time guard: native Cloudflare R2ObjectBody must stay structurally compatible
// with BlobObjectAdapter (for example, adding a `blob?: Blob` field collides with
// R2ObjectBody.blob(): Promise<Blob> and breaks every R2 blob download at runtime).
type AssertAssignable<To, _From extends To> = true;
type _AssertCloudflareR2ObjectCompatible = AssertAssignable<
  Omit<BlobObjectAdapter, "range">,
  R2ObjectBody
>;

/** Native Worker bindings are mentioned only at this platform boundary. */
export type CloudflareStorageBindings = {
  DB: DatabaseAdapter;
  RESOURCES: BlobStoreAdapter;
};

type FixedLengthStreamConstructor = new (
  expectedLength: number | bigint,
  queuingStrategy?: { highWaterMark?: number | bigint },
) => TransformStream<ArrayBuffer | ArrayBufferView, Uint8Array>;

const getFixedLengthStream = () =>
  (globalThis as unknown as { FixedLengthStream?: FixedLengthStreamConstructor }).FixedLengthStream;

const withFixedLengthStreaming = (resources: BlobStoreAdapter): BlobStoreAdapter => {
  const FixedLengthStream = getFixedLengthStream();
  if (!FixedLengthStream) return resources;

  const putStream: NonNullable<BlobStoreAdapter["putStream"]> = async (
    key,
    value,
    byteSize,
    options,
  ) => {
    const fixedLengthStream = new FixedLengthStream(byteSize);
    const inputPromise = (async () => {
      await value.pipeTo(fixedLengthStream.writable);
    })();
    const uploadPromise = (async () => resources.put(key, fixedLengthStream.readable, options))();
    const [inputResult, uploadResult] = await Promise.allSettled([
      inputPromise,
      uploadPromise,
    ]);
    if (inputResult.status === "rejected") throw inputResult.reason;
    if (uploadResult.status === "rejected") throw uploadResult.reason;
    return uploadResult.value;
  };

  return new Proxy(resources, {
    get(target, property) {
      if (property === "putStream") return putStream;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};

/**
 * Adapts native Cloudflare bindings to the storage surface consumed by the
 * application. No route or service should construct this shape directly.
 */
export const createCloudflareStorageAdapter = (
  bindings: CloudflareStorageBindings,
): StorageAdapter => ({
  db: bindings.DB,
  resources: withFixedLengthStreaming(bindings.RESOURCES),
  diagnostics: {
    database: "d1",
    resources: "r2",
    migrationTable: "d1_migrations",
  },
});
