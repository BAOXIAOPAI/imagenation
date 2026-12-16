/** Returns the sole allowed Turnstile hostname for a valid application origin. */
export function configuredTurnstileHostname(value?: string) {
  if (!value) {
    return null;
  }

  try {
    const url = new URL(value);
    const isLocalHttp =
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

    if (
      (url.protocol !== "https:" && !isLocalHttp) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return null;
    }

    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}
