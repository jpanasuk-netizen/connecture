/** Best effort for prose. Transport headers, credentials, tool arguments and
 * reasoning frames are excluded at collection time, before this filter. */
export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(/\b(?:bearer|basic)\s+[\w./+=~-]+/gi, '[redacted]')
    .replace(/\b(?:ct_|sk-|gh[pousr]_|github_pat_|AIza|AKIA|xox[baprs]-|nvapi-|aibus_|hf_)[\w-]{10,}/g, '[redacted]')
    .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]+/g, '[redacted]')
    .replace(/\b(?:api[_ -]?key|token|access[_ -]?token|authorization|cookie|password|passwd|secret|client_secret)["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, '[redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@');
}
