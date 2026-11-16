/** Only our bundled device viewer receives these headers; other documents use native transport. */
export function createDeviceStreamFetch(
  httpBase: string,
  headers: Readonly<Record<string, string>>,
) {
  const base = new URL(httpBase);
  const prefix = `${base.pathname.replace(/\/$/, "")}/`;
  const authenticatedFetch: typeof globalThis.fetch = async (resource, init) => {
    const url = new URL(
      typeof resource === "string"
        ? resource
        : resource instanceof URL
          ? resource.href
          : resource.url,
    );
    if (
      url.protocol !== "https:" ||
      url.origin !== base.origin ||
      !url.pathname.startsWith(prefix) ||
      url.username ||
      url.password ||
      url.hash ||
      /%(?:2f|5c)/i.test(url.pathname)
    )
      throw new Error("The device request left its environment.");
    const requestHeaders = new Headers(resource instanceof Request ? resource.headers : undefined);
    if (init?.headers)
      new Headers(init.headers).forEach((value, name) => requestHeaders.set(name, value));
    for (const [name, value] of Object.entries(headers)) requestHeaders.set(name, value);
    // API endpoints do not redirect. A gateway redirect requires native sign-in; do not
    // follow it into an identity provider or require cross-origin CORS configuration.
    const response = await globalThis.fetch(resource, {
      ...init,
      headers: requestHeaders,
      redirect: "manual",
    });
    const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400) ||
      type === "text/html" ||
      type === "application/xhtml+xml" ||
      (response.url && new URL(response.url).origin !== base.origin)
    ) {
      await response.body?.cancel().catch(() => undefined);
      return new Response(null, { status: 401 });
    }
    return response;
  };
  return authenticatedFetch;
}
