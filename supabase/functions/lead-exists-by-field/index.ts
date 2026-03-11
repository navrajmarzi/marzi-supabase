import {
  corsHeaders,
  escapeCriteriaValue,
  getZohoConfig,
  jsonResponse,
  zohoRequest,
} from "../_shared/zoho.ts";

type ZohoSearchResponse = {
  data?: Array<Record<string, unknown>>;
  info?: Record<string, unknown>;
};

Deno.serve(async (req: Request) => {
  const headers = corsHeaders();

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, headers);
  }

  try {
    const body = (await req.json()) as Record<string, unknown>;
    const moduleApiName = String(body.moduleApiName ?? "Leads");
    const fieldApiName = String(body.fieldApiName ?? "");
    const fieldValue = String(body.fieldValue ?? "");

    if (!fieldApiName || !fieldValue) {
      return jsonResponse(
        { error: "fieldApiName and fieldValue are required." },
        400,
        headers
      );
    }

    const criteria = `(${fieldApiName}:equals:${escapeCriteriaValue(fieldValue)})`;
    const path =
      `/crm/v8/${encodeURIComponent(moduleApiName)}/search?criteria=` +
      encodeURIComponent(criteria) +
      "&page=1&per_page=1";

    const config = getZohoConfig();
    const payload = await zohoRequest<ZohoSearchResponse>(config, path);
    const first = payload.data?.[0] ?? null;

    return jsonResponse(
      {
        exists: Boolean(first),
        leadId: first?.id ?? null,
        lead: first,
      },
      200,
      headers
    );
  } catch (error) {
    return jsonResponse(
      { error: "Failed to query lead.", details: String(error) },
      500,
      headers
    );
  }
});
