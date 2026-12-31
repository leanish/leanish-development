/** The sandbox proxy's per-command credentials, wherever they show up (JVM banners, URLs). */
export function scrubProxyCredentials(text: string): string {
  return text
    .replace(/(proxy(?:User|Password)=)[^\s"\\]+/g, "$1<redacted>")
    // Redact URL user information in diagnostics.
    .replace(/(\/\/)[^\s/@"\\][^\s/@"\\:]*:(?:[^\s/@"\\]+@(?:[^\s/?#"\\]*@)?|@[^\s/?#"\\]*@)/g, "$1<redacted>@");
}
