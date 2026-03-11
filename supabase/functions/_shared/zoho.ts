export type ZohoConfig = {
  accountsBaseUrl: string;
  apiBaseUrl: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
};

type TokenCache = {
  accessToken: string;
  expiresAtMs: number;
};

let tokenCache: TokenCache | null = null;

export function getZohoConfig(): ZohoConfig {
  const accountsBaseUrl = "https://accounts.zoho.in";
  const apiBaseUrl = "https://www.zohoapis.in";
  const clientId = Deno.env.get("ZOHO_CLIENT_ID");
  const clientSecret = Deno.env.get("ZOHO_CLIENT_SECRET");
  const refreshToken = Deno.env.get("ZOHO_REFRESH_TOKEN");

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      "Missing Zoho env vars. Required: ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN"
    );
  }

  return {
    accountsBaseUrl,
    apiBaseUrl,
    clientId,
    clientSecret,
    refreshToken,
  };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

export function corsHeaders(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  };
}

export async function getAccessToken(config: ZohoConfig): Promise<string> {
  const now = Date.now();
  if (tokenCache && tokenCache.expiresAtMs - 60_000 > now) {
    return tokenCache.accessToken;
  }

  const tokenUrl = `${config.accountsBaseUrl}/oauth/v2/token`;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: config.refreshToken,
  });

  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  const payload = (await response.json()) as {
    access_token?: string;
    expires_in?: number | string;
    error?: unknown;
  };
  if (!response.ok || payload.error) {
    throw new Error(`Zoho token error: ${JSON.stringify(payload)}`);
  }

  const expiresIn = Number(payload.expires_in ?? 3600);
  tokenCache = {
    accessToken: String(payload.access_token),
    expiresAtMs: now + expiresIn * 1000,
  };

  return tokenCache.accessToken;
}

export async function zohoRequest<T>(
  config: ZohoConfig,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const token = await getAccessToken(config);
  const url = `${config.apiBaseUrl}${path}`;

  const response = await fetch(url, {
    ...init,
    headers: {
      authorization: `Zoho-oauthtoken ${token}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`Zoho API error (${response.status}): ${JSON.stringify(payload)}`);
  }

  return payload as T;
}

export function escapeCriteriaValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\)/g, "\\)");
}
