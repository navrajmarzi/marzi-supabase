import {
  corsHeaders,
  escapeCriteriaValue,
  getZohoConfig,
  jsonResponse,
  zohoRequest,
} from "../_shared/zoho.ts";

type ZohoSearchResponse = {
  data?: Array<Record<string, unknown>>;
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
    const phone = String(body.phone ?? "");
    const phoneFieldApiName = String(body.phoneFieldApiName ?? "Phone");
    const updates =
      body.updates && typeof body.updates === "object" ? body.updates : null;

    if (!phone || !updates) {
      return jsonResponse(
        { error: "phone and updates object are required." },
        400,
        headers
      );
    }

    const config = getZohoConfig();
    const criteria = `(${phoneFieldApiName}:equals:${escapeCriteriaValue(phone)})`;
    const searchPath =
      `/crm/v8/${encodeURIComponent(moduleApiName)}/search?criteria=` +
      encodeURIComponent(criteria) +
      "&page=1&per_page=1";

    const searchPayload = await zohoRequest<ZohoSearchResponse>(config, searchPath);
    const lead = searchPayload.data?.[0];

    if (!lead?.id) {
      return jsonResponse(
        { updated: false, message: "Lead not found for this phone number." },
        404,
        headers
      );
    }

    const leadId = String(lead.id);
    const updatePath = `/crm/v8/${encodeURIComponent(moduleApiName)}`;
    const updateBody = {
      data: [{ id: leadId, ...updates }],
    };

    const updatePayload = await zohoRequest<Record<string, unknown>>(
      config,
      updatePath,
      {
        method: "PUT",
        body: JSON.stringify(updateBody),
      }
    );

    return jsonResponse(
      {
        updated: true,
        leadId,
        zoho: updatePayload,
      },
      200,
      headers
    );
  } catch (error) {
    return jsonResponse(
      { error: "Failed to update lead.", details: String(error) },
      500,
      headers
    );
  }
});
