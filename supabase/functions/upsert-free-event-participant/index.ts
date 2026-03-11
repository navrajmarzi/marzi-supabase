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

const PHONE_FIELD = "Mobile";
const FIRST_NAME_FIELD = "First Name";
const LAST_NAME_FIELD = "Last_Name";
const CITY_FIELD = "City";
const DOB_FIELD = "DOB";
const AGE_FIELD = "Age";
const PHYSICAL_EVENT_FIELD = "Physical Event";
const FREE_EVENT_FIELD = "Free Event";
const PARTICIPANT_VALUE = "Participant";
const FREE_EVENT_VALUE = "Yes";

function normalizeIndianMobile(input: string): string {
  const digits = input.replace(/\D/g, "");
  if (digits.length >= 10) {
    return `+91${digits.slice(-10)}`;
  }
  throw new Error("Invalid mobile. Expected at least 10 digits.");
}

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
    const mobile = String(body.mobile ?? "");
    const fullName = body.fullName == null ? String(body.name ?? "") : String(body.fullName);
    const firstName = fullName.trim().split(/\s+/).filter(Boolean)[0] ?? "";
    const age = body.age;
    const city = body.city == null ? "" : String(body.city);
    const dob = body.dob == null ? "" : String(body.dob);

    if (!mobile) {
      return jsonResponse({ error: "mobile is required." }, 400, headers);
    }

    const normalizedMobile = normalizeIndianMobile(mobile);
    const config = getZohoConfig();

    const criteria = `(${PHONE_FIELD}:equals:${escapeCriteriaValue(normalizedMobile)})`;
    const searchPath =
      `/crm/v8/${encodeURIComponent(moduleApiName)}/search?criteria=` +
      encodeURIComponent(criteria) +
      "&page=1&per_page=1";

    const searchPayload = await zohoRequest<ZohoSearchResponse>(config, searchPath);
    const existingLead = searchPayload.data?.[0];

    if (existingLead) {
      const leadId = String(existingLead.id);
      const updatePath = `/crm/v8/${encodeURIComponent(moduleApiName)}`;
      const updateData: Record<string, unknown> = {
        id: leadId,
        [FIRST_NAME_FIELD]: firstName || null,
        [LAST_NAME_FIELD]: "-",
        [CITY_FIELD]: city || null,
        [DOB_FIELD]: dob || null,
        [AGE_FIELD]: age ?? null,
        [PHYSICAL_EVENT_FIELD]: PARTICIPANT_VALUE,
        [FREE_EVENT_FIELD]: FREE_EVENT_VALUE,
      };

      const updatePayload = await zohoRequest<Record<string, unknown>>(
        config,
        updatePath,
        {
          method: "PUT",
          body: JSON.stringify({ data: [updateData] }),
        }
      );

      return jsonResponse(
        {
          action: "updated_existing",
          leadId,
          mobile: normalizedMobile,
          zoho: updatePayload,
        },
        200,
        headers
      );
    }

    const createPath = `/crm/v8/${encodeURIComponent(moduleApiName)}`;
    const createData: Record<string, unknown> = {
      [PHONE_FIELD]: normalizedMobile,
      [FIRST_NAME_FIELD]: firstName || null,
      [LAST_NAME_FIELD]: "-",
      [CITY_FIELD]: city || null,
      [DOB_FIELD]: dob || null,
      [AGE_FIELD]: age ?? null,
      [PHYSICAL_EVENT_FIELD]: PARTICIPANT_VALUE,
      [FREE_EVENT_FIELD]: FREE_EVENT_VALUE,
    };

    const createPayload = await zohoRequest<Record<string, unknown>>(config, createPath, {
      method: "POST",
      body: JSON.stringify({
        data: [createData],
        trigger: ["workflow"],
      }),
    });

    return jsonResponse(
      {
        action: "created_new",
        mobile: normalizedMobile,
        zoho: createPayload,
      },
      201,
      headers
    );
  } catch (error) {
    return jsonResponse(
      { error: "Failed to upsert free-event participant.", details: String(error) },
      500,
      headers
    );
  }
});
