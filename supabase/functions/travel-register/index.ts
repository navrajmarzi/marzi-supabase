import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const GSHEET_WEBHOOK_URL = Deno.env.get("TRAVEL_REGISTRATION_GSHEET_WEBHOOK_URL") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-client-info, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method not allowed. Use POST." }),
      { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  try {
    const body = await req.json();
    const { name, phone, travel_slug, travel_name } = body;

    if (!name || !phone) {
      return new Response(
        JSON.stringify({ error: "Missing required fields: name, phone" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const trimmedName = String(name).trim();
    const trimmedPhone = String(phone).trim();
    const slug = travel_slug ? String(travel_slug).trim() : "";
    const travelName = travel_name ? String(travel_name).trim() : "";

    const payload = {
      registered_at: new Date().toISOString(),
      name: trimmedName,
      phone: trimmedPhone,
      travel_slug: slug,
      travel_name: travelName,
    };

    // 1. Append to Google Sheet
    if (GSHEET_WEBHOOK_URL) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(GSHEET_WEBHOOK_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (!res.ok) {
          console.error("GSheet webhook failed:", res.status, await res.text());
        }
      } catch (e) {
        clearTimeout(timeoutId);
        console.error("GSheet webhook error:", e);
      }
    } else {
      console.warn("TRAVEL_REGISTRATION_GSHEET_WEBHOOK_URL not set");
    }

    // 2. Send notification email to travel team
    try {
      await fetch(`${SUPABASE_URL}/functions/v1/send-travel-inquiry-email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({
          name: trimmedName,
          phone: trimmedPhone,
          travel_name: travelName,
          travel_slug: slug,
        }),
      });
    } catch (emailErr) {
      console.error("Email notification error:", emailErr);
    }

    return new Response(
      JSON.stringify({ success: true, message: "Registration recorded" }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error("travel-register error:", err);
    return new Response(
      JSON.stringify({ error: "Internal server error", message: err?.message ?? String(err) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
