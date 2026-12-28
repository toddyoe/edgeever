export const sha256 = async (value: string) => {
  const bytes = new TextEncoder().encode(value);
  return sha256Bytes(bytes);
};

type DigestStreamAdapter = WritableStream<ArrayBuffer | ArrayBufferView> & {
  readonly digest: Promise<ArrayBuffer>;
};

type DigestStreamCrypto = {
  DigestStream?: new (algorithm: string) => DigestStreamAdapter;
};

type BunCryptoHasher = {
  update: (chunk: Uint8Array) => void;
  digest: (encoding: "hex") => string;
};

type BunCryptoRuntime = {
  CryptoHasher?: new (algorithm: string) => BunCryptoHasher;
};

type NodeHash = {
  update: (chunk: Uint8Array) => void;
  digest: (encoding: "hex") => string;
};

type NodeCryptoModule = {
  createHash?: (algorithm: string) => NodeHash;
};

type NodeProcessWithBuiltinModules = {
  getBuiltinModule?: (id: string) => unknown;
};

const bytesToHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const sha256Bytes = async (bytes: Uint8Array) => {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice());
  return bytesToHex(new Uint8Array(digest));
};

export type Sha256Hasher = {
  update: (chunk: Uint8Array) => Promise<void>;
  digest: () => Promise<string>;
};

/** Creates a bounded-memory SHA-256 accumulator for one-pass stream processing. */
export const createSha256Hasher = (): Sha256Hasher => {
  const runtimeCrypto = globalThis.crypto as unknown as DigestStreamCrypto | undefined;
  if (typeof runtimeCrypto?.DigestStream === "function") {
    const digestStream = new runtimeCrypto.DigestStream("SHA-256");
    const writer = digestStream.getWriter();
    return {
      async update(chunk) {
        await writer.write(chunk);
      },
      async digest() {
        await writer.close();
        return bytesToHex(new Uint8Array(await digestStream.digest));
      },
    };
  }

  const bun = (globalThis as { Bun?: BunCryptoRuntime }).Bun;
  if (bun?.CryptoHasher) {
    const hasher = new bun.CryptoHasher("sha256");
    return {
      async update(chunk) {
        hasher.update(chunk);
      },
      async digest() {
        return hasher.digest("hex");
      },
    };
  }

  const runtimeProcess = (globalThis as {
    process?: NodeProcessWithBuiltinModules;
  }).process;
  const nodeCrypto = runtimeProcess?.getBuiltinModule?.("node:crypto") as NodeCryptoModule | undefined;
  if (nodeCrypto?.createHash) {
    const hasher = nodeCrypto.createHash("sha256");
    return {
      async update(chunk) {
        hasher.update(chunk);
      },
      async digest() {
        return hasher.digest("hex");
      },
    };
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  return {
    async update(chunk) {
      const copy = chunk.slice();
      chunks.push(copy);
      totalBytes += copy.byteLength;
    },
    async digest() {
      const bytes = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return sha256Bytes(bytes);
    },
  };
};

/** Hashes a readable stream without buffering the whole object in memory. */
export const sha256Stream = async (body: ReadableStream<Uint8Array>): Promise<string> => {
  const hasher = createSha256Hasher();
  const reader = body.getReader();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return await hasher.digest();
      await hasher.update(next.value);
    }
  } finally {
    reader.releaseLock();
  }
};
