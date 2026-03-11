import { corsHeaders, getZohoConfig, jsonResponse, zohoRequest } from "../_shared/zoho.ts";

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
    const lead =
      body.lead && typeof body.lead === "object" ? body.lead : null;
    const trigger = Array.isArray(body.trigger) ? body.trigger : ["workflow"];

    if (!lead) {
      return jsonResponse({ error: "lead object is required." }, 400, headers);
    }

    const config = getZohoConfig();
    const path = `/crm/v8/${encodeURIComponent(moduleApiName)}`;
    const payload = await zohoRequest<Record<string, unknown>>(config, path, {
      method: "POST",
      body: JSON.stringify({
        data: [lead],
        trigger,
      }),
    });

    return jsonResponse({ created: true, zoho: payload }, 201, headers);
  } catch (error) {
    return jsonResponse(
      { error: "Failed to create lead.", details: String(error) },
      500,
      headers
    );
  }
});
