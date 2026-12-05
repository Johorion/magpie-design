export function readCredential(auth) {
  const metadata = auth?.metadata ?? {}
  return {
    cookie: String(metadata.cookie ?? auth?.access ?? "").trim(),
    csrf: String(metadata.csrf ?? "").trim(),
  }
}
