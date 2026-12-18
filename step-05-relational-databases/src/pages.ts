/**
 * The three small pages a person sees while connecting the server from
 * Claude or ChatGPT. Plain HTML with a little JavaScript, no framework.
 *
 * Better Auth sends the browser here with a SIGNED copy of the OAuth request in
 * the URL (it ends with &sig=...). Each page posts that signed query back as
 * `oauth_query`, so Better Auth can carry on with the right request, and a
 * page can't change the request because the signature would no longer match.
 */

// Copies only the signed part of the query string, the same way Better Auth's
// own browser client (oauthProviderClient) does.
const SIGNED_QUERY_SCRIPT = `
function signedOAuthQuery() {
  const params = new URLSearchParams(location.search);
  if (!params.has("sig")) return undefined;
  const names = new Set(params.getAll("ba_param"));
  if (names.size === 0) return undefined;
  const signed = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || names.has(key)) signed.append(key, value);
  }
  return signed.toString();
}
async function post(path, body, withOAuthQuery = true) {
  const response = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(withOAuthQuery ? { ...body, oauth_query: signedOAuthQuery() } : body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error_description || "Something went wrong (" + response.status + ").");
  return data;
}
// Better Auth answers with { redirect: true, url } when the OAuth flow moves on.
function follow(data, fallback) {
  if (data && data.url) location.href = data.url;
  else if (fallback) fallback();
}
function showError(error) {
  const box = document.getElementById("error");
  box.textContent = error.message;
  box.hidden = false;
}
`;

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom sales</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  /* "label { display: block }" below would otherwise beat the hidden attribute. */
  [hidden] { display: none !important; }
  body { max-width: 26rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin-top: .8rem; font-weight: 600; }
  input { width: 100%; padding: .5rem; box-sizing: border-box; font: inherit; }
  button { margin-top: 1rem; padding: .55rem 1rem; font: inherit; cursor: pointer; }
  .muted { opacity: .75; font-size: .9rem; }
  #error { color: #c62828; }
  code { word-break: break-all; }
  ul { padding-left: 1.2rem; }
</style>
</head>
<body>
${body}
<p id="error" hidden></p>
<script>${SIGNED_QUERY_SCRIPT}${script}</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // These pages must never be shown inside another site's frame (clickjacking).
      "x-frame-options": "DENY",
      "content-security-policy": "frame-ancestors 'none'",
      "cache-control": "no-store",
    },
  });
}

export function signInPage(): Response {
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom sales</h1>
<p class="muted">An AI app (Claude or ChatGPT) wants to use your company's sales data. Sign in, or create an account if this is your first time.</p>
<form id="form">
  <label id="name-label" hidden>Your name <input id="name" autocomplete="name"></label>
  <label>Email <input id="email" type="email" required autocomplete="email"></label>
  <label>Password <input id="password" type="password" required minlength="10" autocomplete="current-password"></label>
  <button type="submit" id="submit">Sign in</button>
</form>
<p class="muted"><a href="#" id="toggle">New here? Create an account</a></p>`,
    `
let creating = false;
document.getElementById("toggle").onclick = (event) => {
  event.preventDefault();
  creating = !creating;
  document.getElementById("name-label").hidden = !creating;
  document.getElementById("name").required = creating;
  document.getElementById("submit").textContent = creating ? "Create account" : "Sign in";
  event.target.textContent = creating ? "Already have an account? Sign in" : "New here? Create an account";
};
document.getElementById("form").onsubmit = async (event) => {
  event.preventDefault();
  const email = document.getElementById("email").value;
  const password = document.getElementById("password").value;
  try {
    const data = creating
      ? await post("/sign-up/email", { name: document.getElementById("name").value, email, password })
      : await post("/sign-in/email", { email, password });
    follow(data, () => showError(new Error("Signed in. You can close this tab and go back to the app.")));
  } catch (error) { showError(error); }
};`,
  );
}

export function consentPage(): Response {
  return page(
    "Allow access",
    `<h1>Allow access to your sales data?</h1>
<p>This app wants to use your company's Stockroom sales data:</p>
<p><code id="client"></code></p>
<p class="muted">It will be able to <strong>read</strong> the sales data (customers, products and orders) of the company you chose. It cannot change anything. You can disconnect it at any time from the app's connector settings.</p>
<p class="muted">Requested access: <span id="scope"></span></p>
<button id="allow">Allow</button> <button id="deny">Deny</button>`,
    `
const params = new URLSearchParams(location.search);
// textContent, never innerHTML: these values come from the URL.
document.getElementById("client").textContent = params.get("client_id") || "an unknown app";
document.getElementById("scope").textContent = params.get("scope") || "basic access";
async function answer(accept) {
  try { follow(await post("/oauth2/consent", { accept })); } catch (error) { showError(error); }
}
document.getElementById("allow").onclick = () => answer(true);
document.getElementById("deny").onclick = () => answer(false);`,
  );
}

export function chooseCompanyPage(): Response {
  return page(
    "Choose a company",
    `<h1>Which company is this connection for?</h1>
<p class="muted">You belong to more than one company. The AI app will only see the sales data of the company you choose here. To switch later, disconnect and connect again.</p>
<ul id="companies"><li>Loading…</li></ul>`,
    `
async function load() {
  const response = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
  if (!response.ok) { showError(new Error("Could not load your companies. Sign in again.")); return; }
  const companies = await response.json();
  const list = document.getElementById("companies");
  list.textContent = "";
  for (const company of companies) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.textContent = company.name;
    button.onclick = async () => {
      try {
        // Better Auth checks that the user really is a member before switching.
        // (No oauth_query here: this call only switches the company.)
        await post("/organization/set-active", { organizationId: company.id }, false);
        follow(await post("/oauth2/continue", { postLogin: true }));
      } catch (error) { showError(error); }
    };
    item.append(button);
    list.append(item);
  }
}
load();`,
  );
}
