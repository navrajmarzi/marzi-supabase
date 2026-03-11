// Setup type definitions for built-in Supabase Runtime APIs
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

/**
 * Edge Function: Zoho CRM sync for events_registrations (Database Webhook handler).
 *
 * Triggered by Supabase Database Webhook on INSERT into events_registrations.
 * Maps the inserted row to Zoho CRM "Event Registrations" module and creates a record.
 *
 * Required env (Supabase Edge Function secrets):
 *   ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN, ZOHO_REGION, ZOHO_CRM_MODULE
 */

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// Supabase Database Webhook payload (INSERT)
type WebhookPayload = {
  type: string;
  table: string;
  schema: string;
  record: Record<string, unknown>;
  old_record: null;
};

// Map events_registrations row to Zoho Event Registrations module field API names
function mapToZohoRecord(record: Record<string, unknown>): Record<string, unknown> {
  const zoho: Record<string, unknown> = {};

  if (record.name != null && record.name !== "") zoho["Name"] = String(record.name).trim();
  if (record.mobile_number != null && record.mobile_number !== "")
    zoho["Mobile_Number"] = String(record.mobile_number);
  if (record.city != null && record.city !== "") zoho["City"] = String(record.city).trim();
  if (record.age != null && record.age !== "") {
    const n = Number(record.age);
    if (!Number.isNaN(n)) zoho["Age"] = n;
  }
  if (record.event_id != null && record.event_id !== "") {
    const n = Number(record.event_id);
    if (!Number.isNaN(n)) zoho["Event_ID"] = n;
  }
  if (record.no_of_tickets != null && record.no_of_tickets !== "") {
    const n = Number(record.no_of_tickets);
    if (!Number.isNaN(n)) zoho["No_of_Tickets"] = n;
  }
  if (record.coupon_code != null && record.coupon_code !== "")
    zoho["Coupon_Code"] = String(record.coupon_code).trim();

  if (record.created_at != null && record.created_at !== "") {
    const raw = String(record.created_at);
    // Zoho date format: yyyy-MM-dd; datetime: yyyy-MM-ddTHH:mm:ss+00:00
    const datePart = raw.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) zoho["Registration_Date"] = datePart;
  }

  return zoho;
}

async function getZohoAccessToken(): Promise<string> {
  const clientId = Deno.env.get("ZOHO_CLIENT_ID");
  const clientSecret = Deno.env.get("ZOHO_CLIENT_SECRET");
  const refreshToken = Deno.env.get("ZOHO_REFRESH_TOKEN");
  const region = Deno.env.get("ZOHO_REGION") || "com";

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error("Missing Zoho env: ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, or ZOHO_REFRESH_TOKEN");
  }

  const tokenUrl = `https://accounts.zoho.${region}/oauth/v2/token`;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });

  const res = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Zoho token request failed: ${res.status} ${text}`);
  }

  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) {
    throw new Error("Zoho token response missing access_token");
  }
  return data.access_token;
}

async function createZohoRecord(
  region: string,
  moduleApiName: string,
  accessToken: string,
  record: Record<string, unknown>
): Promise<{ ok: boolean; status: number; body: string }> {
  const url = `https://www.zohoapis.${region}/crm/v2/${moduleApiName}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Zoho-oauthtoken ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ data: [record] }),
  });

  const body = await res.text();
  return { ok: res.ok, status: res.status, body };
}

Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    let payload: WebhookPayload;
    try {
      payload = (await req.json()) as WebhookPayload;
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }

    if (payload.type !== "INSERT" || payload.table !== "events_registrations") {
      return json({
        ok: true,
        skipped: true,
        reason: "Not an INSERT on events_registrations",
      });
    }

    const record = payload.record;
    if (!record || typeof record !== "object") {
      return json({ error: "Missing or invalid record in payload" }, 400);
    }

    const region = Deno.env.get("ZOHO_REGION") || "com";
    const moduleApiName = Deno.env.get("ZOHO_CRM_MODULE") || "Event_Registrations";

    const accessToken = await getZohoAccessToken();
    const zohoRecord = mapToZohoRecord(record);
    const result = await createZohoRecord(region, moduleApiName, accessToken, zohoRecord);

    if (!result.ok) {
      console.error("Zoho CRM insert failed:", result.status, result.body);
      return json(
        { error: "Zoho CRM sync failed", status: result.status, details: result.body },
        502
      );
    }

    return json({ ok: true, synced: true });
  } catch (err) {
    console.error("zoho-sync-registration error:", err);
    return json(
      {
        error: "Zoho sync failed",
        message: err instanceof Error ? err.message : String(err),
      },
      500
    );
  }
});
