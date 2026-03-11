import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

async function sendCleverTapEvent(eventData: Record<string, any>) {
  const accountId = Deno.env.get("CLEVERTAP_ACCOUNT_ID");
  const passcode = Deno.env.get("CLEVERTAP_PASSCODE");

  if (!accountId || !passcode) {
    throw new Error("CleverTap credentials not configured");
  }

  try {
    const res = await fetch("https://eu1.api.clevertap.com/1/upload", {
      method: "POST",
      headers: {
        "X-CleverTap-Account-Id": accountId,
        "X-CleverTap-Passcode": passcode,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        d: [
          {
            identity: eventData.kids_identity,
            ts: Math.floor(Date.now() / 1000),
            type: "event",
            evtName: "parentsday_contact_submitted",
            evtData: eventData,
          },
        ],
      }),
    });

    const result = await res.json();
    console.log("CleverTap request body:", JSON.stringify({ d: [{ identity: eventData.kids_identity, ts: Math.floor(Date.now() / 1000), type: "event", evtName: "parentsday_contact_submitted", evtData: eventData }] }));
    console.log("CleverTap response:", JSON.stringify(result));

    // Check if event was actually processed
    if (result.unprocessed && result.unprocessed.length > 0) {
      console.error("CleverTap unprocessed events:", JSON.stringify(result.unprocessed));
      throw new Error(`CleverTap rejected event: ${JSON.stringify(result.unprocessed)}`);
    }

    return result;
  } catch (err) {
    console.error("CleverTap event send error:", err);
    throw err;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method not allowed" }),
      { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    const body = await req.json();

    // Validate required fields
    const required = [
      "templateType",
      "receiverName",
      "receiverPhone",
      "receiverCity",
      "receiverAge",
      "message",
      "deliveryDate",
      "deliveryTime",
      "senderName",
      "senderPhone",
    ];
    for (const field of required) {
      if (!body[field] && body[field] !== 0) {
        return new Response(
          JSON.stringify({ error: `Missing required field: ${field}` }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    // 1. Run entire submission + voucher assignment as a single DB transaction
    const { data: txResult, error: txError } = await supabase.rpc("md_submit_greeting", {
      p_template_type: body.templateType,
      p_receiver_name: body.receiverName,
      p_receiver_phone: body.receiverPhone,
      p_receiver_email: body.receiverEmail || "",
      p_receiver_city: body.receiverCity,
      p_receiver_age: Number(body.receiverAge),
      p_message: body.message,
      p_delivery_date: body.deliveryDate,
      p_delivery_time: body.deliveryTime,
      p_sender_name: body.senderName,
      p_sender_phone: body.senderPhone,
      p_sender_email: body.senderEmail || "",
      p_whatsapp_consent: body.whatsappConsent ?? false,
      p_source: body.source || "",
    });

    if (txError) {
      console.error("Transaction error:", txError);
      if (txError.code === "23505") {
        return new Response(
          JSON.stringify({ error: "A greeting has already been scheduled for this number" }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      throw txError;
    }

    // 2. Send CleverTap event — if this fails, roll back the entire transaction
    try {
      const senderPhoneWithCode = body.senderPhone.startsWith("+") ? body.senderPhone : `+91${body.senderPhone}`;
      const receiverPhoneWithCode = body.receiverPhone.startsWith("+") ? body.receiverPhone : `+91${body.receiverPhone}`;
      await sendCleverTapEvent({
        kids_identity: senderPhoneWithCode,
        parent_identity: receiverPhoneWithCode,
        kids_mobile: senderPhoneWithCode,
        parent_mobile: receiverPhoneWithCode,
        parent_name: body.receiverName,
        parent_age: Number(body.receiverAge),
        parent_city: body.receiverCity,
        gift_receive_date: `${body.deliveryDate} ${body.deliveryTime}`,
        greeting_link: `https://marzi.in/campaign/mothersday/greeting/${txResult.submission_id}`,
        pronto_voucher: txResult.pronto_voucher || null,
        orange_health_voucher: txResult.orange_health_voucher || null,
      });
    } catch (ctErr) {
      console.error("CleverTap failed, rolling back submission:", ctErr);

      // Unassign vouchers
      await supabase
        .from("md_gift_vouchers")
        .update({ submission_id: null, status: "available" })
        .eq("submission_id", txResult.submission_id);

      // Delete submission
      await supabase
        .from("md_submissions")
        .delete()
        .eq("id", txResult.submission_id);

      throw new Error("Failed to send CleverTap event. Submission rolled back.");
    }

    return new Response(
      JSON.stringify({
        success: true,
        submission_id: txResult.submission_id,
        vouchers: {
          pronto: txResult.pronto_voucher || null,
          orange_health: txResult.orange_health_voucher || null,
        },
      }),
      {
        status: 201,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err) {
    console.error(err);
    return new Response(
      JSON.stringify({ error: "Internal server error", message: err?.message ?? err }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
