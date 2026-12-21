import { createHash } from "node:crypto"

export function readCredential(auth) {
  const metadata = auth?.metadata ?? {}
  return {
    cookie: String(metadata.cookie ?? auth?.access ?? "").trim(),
    csrf: String(metadata.csrf ?? "").trim(),
  }
}

/** Stable cache key derived from the cookie; never stores or returns the plaintext cookie. */
export function credentialHash(credential) {
  const cookie = String(credential?.cookie ?? "").trim()
  if (!cookie) return ""
  return createHash("sha256").update(cookie).digest("hex").slice(0, 24)
}
