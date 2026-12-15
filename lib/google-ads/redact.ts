/** Masque jetons, secrets et en-têtes avant toute journalisation ou persistance. */
export function redact(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/g, "Bearer [masqué]")
    .replace(/ya29\.[A-Za-z0-9._\-]+/g, "[jeton masqué]")
    .replace(/1\/\/[A-Za-z0-9._\-]{10,}/g, "[jeton masqué]")
    .replace(/("?(?:client_secret|refresh_token|access_token|developer[_-]?token|authorization)"?\s*[:=]\s*)("[^"]*"|[^\s&,}]+)/gi, "$1[masqué]")
    .replace(/\b(gclid|gbraid|wbraid)=[^&\s"]+/gi, "$1=[masqué]")
    .slice(0, 500);
}
