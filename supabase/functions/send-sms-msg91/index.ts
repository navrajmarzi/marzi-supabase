// supabase/functions/send-sms-msg91/index.ts
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const MSG91_AUTH_KEY = Deno.env.get("MSG91_AUTH_KEY") || "";
const MSG91_API_URL = "https://control.msg91.com/api/v5/flow";

serve(async (req: Request) => {
  // Only allow POST
  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method not allowed" }),
      { status: 405, headers: { "Content-Type": "application/json" } }
    );
  }

  try {
    const body = await req.json();

    // Expected payload from frontend
    const {
      template_id,           // MSG91 Flow/Template ID (required)
      mobiles,               // string or string[] — Indian numbers with 91 prefix
      variables,             // object e.g. { VAR1: "John", VAR2: "OTP1234" }
      short_url = "0",       // "1" = shorten links, "0" = don't (optional)
      realTimeResponse = "1", // optional — gives faster response
    } = body;

    if (!template_id) {
      throw new Error("template_id is required");
    }

    if (!mobiles || (Array.isArray(mobiles) && mobiles.length === 0)) {
      throw new Error("At least one mobile number is required");
    }

    // Normalize mobiles to array
    const mobileList = Array.isArray(mobiles) ? mobiles : [mobiles];

    // Build recipients array (MSG91 expects this format)
    const recipients = mobileList.map((mobile: string) => {
      // Ensure mobile has country code (e.g. 919xxxxxxxxx)
      const cleaned = mobile.replace(/\D/g, "");
      if (!cleaned.startsWith("91") && cleaned.length === 10) {
        return { mobiles: "91" + cleaned, ...variables };
      }
      return { mobiles: cleaned, ...variables };
    });

    const payload = {
      template_id,
      short_url,
      realTimeResponse,
      recipients,
    };

    const response = await fetch(MSG91_API_URL, {
      method: "POST",
      headers: {
        "Authkey": MSG91_AUTH_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const result = await response.json();

    if (!response.ok || result.type !== "success") {
      console.error("MSG91 error:", result);
      return new Response(
        JSON.stringify({
          error: "Failed to send SMS",
          details: result.message || result,
        }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: result.message || "SMS queued successfully",
        request_id: result.request_id, // useful for tracking
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (err: any) {
    console.error(err);
    return new Response(
      JSON.stringify({ error: err.message || "Internal server error" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
});
