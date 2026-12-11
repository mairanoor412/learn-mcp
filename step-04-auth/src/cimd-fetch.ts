import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * How our auth server downloads a Client ID Metadata Document (CIMD).
 *
 * When Claude or ChatGPT connects, its client_id is a URL (for example
 * https://chatgpt.com/oauth/client.json). Better Auth's cimd() plugin fetches
 * that URL to learn the client's name and redirect URIs. The plugin leaves the
 * network part to us, because it differs per runtime. This is the Workers one.
 *
 * Safety rules:
 * - HTTPS only.
 * - Never follow a redirect (301, 302, 303, 307, 308). A redirect could send
 *   our server to an address the client_id never named. We refuse it.
 * - 304 Not Modified is NOT a redirect: the plugin revalidates a cached
 *   document with If-None-Match, and 304 means "your copy is still good".
 *   So 304 is passed through.
 * - Workers' fetch() cannot reach private or internal networks, so the
 *   "resolve DNS once and refuse private addresses" rule from the Node
 *   transport is enforced by the platform here.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.protocol !== "https:") {
    throw new TypeError("Client metadata documents must be fetched over HTTPS.");
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    throw new TypeError("Client metadata documents are only fetched with GET or HEAD.");
  }

  // redirect: "manual" makes fetch() hand us the 3xx response instead of following it.
  const response = await fetch(request, { redirect: "manual" });

  if (isRedirect(response.status)) {
    throw new TypeError(
      `Refused a ${response.status} redirect from ${url.origin}: client metadata documents must be served directly.`,
    );
  }
  return response;
};

/** 3xx statuses that move the request elsewhere. 304 is not one of them. */
export function isRedirect(status: number): boolean {
  return status >= 300 && status < 400 && status !== 304;
}
