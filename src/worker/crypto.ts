const encoder = new TextEncoder();

function base64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

export function randomToken(): string {
  return base64(crypto.getRandomValues(new Uint8Array(32)))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function encryptionKey(secret: string | undefined): Promise<CryptoKey> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64(secret ?? "");
  } catch {
    throw new Error("ENCRYPTION_KEY must be base64 encoding of exactly 32 bytes");
  }
  if (bytes.byteLength !== 32) {
    throw new Error("ENCRYPTION_KEY must be base64 encoding of exactly 32 bytes");
  }
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(value: string, secret: string | undefined): Promise<string> {
  const key = await encryptionKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(value));
  return `v1:${base64(iv)}:${base64(new Uint8Array(ciphertext))}`;
}

export async function decrypt(value: string, secret: string | undefined): Promise<string> {
  const [version, iv, ciphertext, extra] = value.split(":");
  if (version !== "v1" || !iv || !ciphertext || extra !== undefined) {
    throw new Error("Invalid encrypted credential format");
  }
  const key = await encryptionKey(secret);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv) }, key, fromBase64(ciphertext),
  );
  return new TextDecoder().decode(plaintext);
}

export async function verifySignature(
  body: BufferSource,
  signature: string | null,
  secret: string,
): Promise<boolean> {
  if (!signature || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;

  const digest = new Uint8Array(32);
  for (let index = 0; index < digest.length; index++) {
    const offset = 7 + index * 2;
    digest[index] = Number.parseInt(signature.slice(offset, offset + 2), 16);
  }

  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  return crypto.subtle.verify("HMAC", key, digest, body);
}
