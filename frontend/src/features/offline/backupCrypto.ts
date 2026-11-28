export const MAX_BACKUP_BYTES = 128 * 1024 * 1024
export const MIN_BACKUP_PASSWORD_LENGTH = 12
export const MAX_BACKUP_PASSWORD_LENGTH = 512

// The binary envelope is magic, salt, nonce, and ciphertext with its GCM tag.
const MAGIC = new TextEncoder().encode('LEXBKP2\n')
const SALT_LENGTH = 16
const NONCE_LENGTH = 12
const TAG_LENGTH = 16
const HEADER_LENGTH = MAGIC.length + SALT_LENGTH + NONCE_LENGTH
const PBKDF2_ITERATIONS = 600_000

export class BackupPassphraseRequired extends Error {
  constructor() { super('Enter the password for this offline backup.') }
}

function webCrypto() {
  if (!globalThis.crypto?.subtle) throw new Error('Encrypted backups require a secure connection and a current version of Lexora.')
  return globalThis.crypto
}

function readBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = reader.onabort = () => reject(new Error('Could not read the backup file.'))
    reader.readAsArrayBuffer(blob)
  })
}

async function deriveKey(crypto: Crypto, password: string, salt: Uint8Array<ArrayBuffer>, purpose: 'encrypt' | 'decrypt') {
  const secret = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS},
    secret, {name: 'AES-GCM', length: 256}, false, [purpose])
}

export async function encryptOfflineBackup(json: Blob, password: string): Promise<Blob> {
  if (json.size + HEADER_LENGTH + TAG_LENGTH > MAX_BACKUP_BYTES) {
    throw new Error('This library exceeds the 128 MiB limit for a restorable backup.')
  }
  if (password.trim().length < MIN_BACKUP_PASSWORD_LENGTH || password.length > MAX_BACKUP_PASSWORD_LENGTH) {
    throw new Error(`Use ${MIN_BACKUP_PASSWORD_LENGTH}–${MAX_BACKUP_PASSWORD_LENGTH} characters for the backup password.`)
  }
  const crypto = webCrypto()
  const header = new Uint8Array(HEADER_LENGTH)
  header.set(MAGIC)
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_LENGTH)
  const nonce = header.subarray(MAGIC.length + SALT_LENGTH)
  crypto.getRandomValues(salt)
  crypto.getRandomValues(nonce)
  const key = await deriveKey(crypto, password, salt, 'encrypt')
  const ciphertext = await crypto.subtle.encrypt({name: 'AES-GCM', iv: nonce, additionalData: header}, key, await readBytes(json))
  return new Blob([header, ciphertext], {type: 'application/octet-stream'})
}

export async function isEncryptedOfflineBackup(file: File): Promise<boolean> {
  const prefix = new Uint8Array(await readBytes(file.slice(0, MAGIC.length)))
  return prefix.length === MAGIC.length && MAGIC.every((byte, index) => byte === prefix[index])
}

export async function decryptOfflineBackup(file: File, password?: string): Promise<string> {
  if (file.size <= HEADER_LENGTH + TAG_LENGTH) throw new Error('This encrypted backup is incomplete.')
  if (!password) throw new BackupPassphraseRequired()
  if (password.length > MAX_BACKUP_PASSWORD_LENGTH) throw new Error('Incorrect password or damaged backup.')
  const crypto = webCrypto()
  const bytes = new Uint8Array(await readBytes(file))
  const header = bytes.subarray(0, HEADER_LENGTH)
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_LENGTH)
  const nonce = header.subarray(MAGIC.length + SALT_LENGTH)
  const key = await deriveKey(crypto, password, salt, 'decrypt')
  let decrypted: ArrayBuffer
  try {
    decrypted = await crypto.subtle.decrypt({name: 'AES-GCM', iv: nonce, additionalData: header}, key, bytes.subarray(HEADER_LENGTH))
  } catch {
    throw new Error('Incorrect password or damaged backup.')
  }
  return new TextDecoder().decode(decrypted)
}
