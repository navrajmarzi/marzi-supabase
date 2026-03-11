import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const GSHEET_WEBHOOK_URL = "https://script.google.com/macros/s/AKfycbxZkP58wgMSRR4tz8ExV31GUG_j2PwTMbtpT7Ni0GMEiMq5CIOp26GB4uscioy9oDP3/exec";
const PROMOTER_GSHEET_WEBHOOK_URL = "https://script.google.com/macros/s/AKfycbzBW2HIW8xWkpfl4CNp2lgvvJJsgzIhwG141S_i-CBxXNLgZ2nNUaMsgNJ67N8Q3bc3ig/exec";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  );

  try {
    const body = await req.json();
    const {
      razorpay_invoice_id,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      event_id,
      event_name,
      amount_paid,
      tickets_count,
      user_details,
    } = body;


    const keyId = Deno.env.get("RAZORPAY_KEY_ID");
    const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");

    if (!keyId || !keySecret) {
      throw new Error("Razorpay keys not configured");
    }

    let registration: any = null;
    let paymentId: string | null = null;
    let invoiceUrl: string | null = null;

    /* ==========================================================
       PATH A: Invoice-based verification
    ========================================================== */
    if (razorpay_invoice_id) {
      const auth = btoa(`${keyId}:${keySecret}`);
      const invoiceRes = await fetch(
        `https://api.razorpay.com/v1/invoices/${razorpay_invoice_id}`,
        {
          method: "GET",
          headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!invoiceRes.ok) {
        throw new Error(`Failed to fetch invoice: ${await invoiceRes.text()}`);
      }

      const invoiceData = await invoiceRes.json();

      if (invoiceData.status !== "paid") {
        return json({ error: "Invoice not paid yet" }, 400);
      }

      paymentId = invoiceData.payment_id || null;
      invoiceUrl = invoiceData.short_url || null;

      const { data, error } = await supabase
        .from("events_registrations")
        .select("*")
        .eq("razorpay_invoice_id", razorpay_invoice_id)
        .single();

      if (error || !data) {
        return json({ error: "Registration not found for this invoice" }, 404);
      }
      registration = data;

    /* ==========================================================
       PATH B: Order + signature verification
    ========================================================== */
    } else if (razorpay_order_id && razorpay_payment_id && razorpay_signature) {
      const message = `${razorpay_order_id}|${razorpay_payment_id}`;
      const encoder = new TextEncoder();
      const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(keySecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const signatureBuffer = await crypto.subtle.sign(
        "HMAC",
        key,
        encoder.encode(message)
      );
      const expectedSignature = Array.from(new Uint8Array(signatureBuffer))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

      if (expectedSignature !== razorpay_signature) {
        return json({ error: "Invalid payment signature" }, 400);
      }

      paymentId = razorpay_payment_id;

      const { data, error } = await supabase
        .from("events_registrations")
        .select("*")
        .eq("razorpay_order_id", razorpay_order_id)
        .single();

      if (error || !data) {
        return json({ error: "Registration not found for this order" }, 404);
      }
      registration = data;

    } else {
      return json(
        { error: "Provide razorpay_invoice_id OR razorpay_order_id + razorpay_payment_id + razorpay_signature" },
        400
      );
    }

    /* ==========================================================
       HELPER: Build GSheet payload from registration
    ========================================================== */
    const ud = user_details || {};
    const buildGSheetPayload = (amountPaid: number) => ({
      event_id: String(registration.event_id || event_id || ""),
      event_name: event_name || "",
      name: String(ud.name || registration.name || "").trim(),
      mobile_number: String(
        ud.mobile_number || ud.phone || registration.mobile_number || ""
      ).trim(),
      age: ud.age != null ? String(ud.age) : registration.age ? String(registration.age) : "",
      city: String(ud.city || registration.city || "").trim(),
      tickets_count: tickets_count || registration.no_of_tickets || 1,
      payment_status: "paid",
      razorpay_order_id: registration.razorpay_order_id || "",
      razorpay_payment_id: paymentId || registration.razorpay_payment_id || "",
      referred_by: String(ud.referred_by || registration.referred_by || "").trim(),
      amount_paid: amountPaid,
      dob: registration.date_of_birth || "",
    });

    /* ==========================================================
       HELPER: Build email payload from registration
    ========================================================== */
    const buildEmailPayload = (amountPaid: number) => ({
      name: String(ud.name || registration.name || "").trim(),
      mobile_number: String(ud.mobile_number || ud.phone || registration.mobile_number || "").trim(),
      age: ud.age ?? registration.age ?? null,
      event_id: String(registration.event_id || event_id || ""),
      event_name: event_name || null,
      amount_paid: amountPaid,
      tickets_count: tickets_count || registration.no_of_tickets || 1,
    });

    /* ==========================================================
       IDEMPOTENCY: Already processed?
    ========================================================== */
    if (registration.status === "active" || registration.payment_status === "paid") {
      // Still fire GSheet + email in case they were missed (razorpay-webhook may have beaten us)
      await fireGSheetWebhook(buildGSheetPayload(registration.amount_paid ?? 0));
      if (registration.campaign_name === "promoter") {
        await fireGSheetWebhook(buildGSheetPayload(registration.amount_paid ?? 0), PROMOTER_GSHEET_WEBHOOK_URL);
      }
      fireRegistrationEmail(buildEmailPayload(registration.amount_paid ?? 0));

      // Ensure user_profiles is created even if webhook beat us
      await upsertUserProfile(supabase, registration);

      return json({
        success: true,
        message: "Already processed",
        registration_id: registration.id,
        ...(invoiceUrl && { razorpay_invoice_url: invoiceUrl }),
      });
    }

    /* ==========================================================
       UPDATE REGISTRATION TO ACTIVE
    ========================================================== */
    const finalAmountPaid =
      amount_paid != null
        ? Math.round(Number(amount_paid))
        : registration.amount_paid;

    const { error: updateError } = await supabase
      .from("events_registrations")
      .update({
        status: "active",
        payment_status: "paid",
        razorpay_payment_id: paymentId,
        amount_paid: finalAmountPaid,
        ...(razorpay_signature && { razorpay_signature }),
      })
      .eq("id", registration.id);

    if (updateError) {
      throw new Error(`Failed to update registration: ${updateError.message}`);
    }

    /* ==========================================================
       MARK FIRST-TIME DISCOUNT AS USED + ENSURE PROFILE EXISTS
    ========================================================== */
    await upsertUserProfile(supabase, registration);

    /* ==========================================================
       MSG91 RECEIPT SMS
    ========================================================== */
    await sendReceiptSMS({
      mobile_number: String(registration.mobile_number),
      event_name: event_name || "Event",
      amount_paid: finalAmountPaid,
      payment_id: paymentId || "",
    });

    /* ==========================================================
       GSHEET WEBHOOK
    ========================================================== */
    await fireGSheetWebhook(buildGSheetPayload(finalAmountPaid != null ? finalAmountPaid : 0));
    if (registration.campaign_name === "promoter") {
      await fireGSheetWebhook(buildGSheetPayload(finalAmountPaid != null ? finalAmountPaid : 0), PROMOTER_GSHEET_WEBHOOK_URL);
    }

    /* ==========================================================
       REGISTRATION EMAIL (fire-and-forget)
    ========================================================== */
    fireRegistrationEmail(buildEmailPayload(finalAmountPaid ?? 0));

    /* ==========================================================
       SUCCESS RESPONSE
    ========================================================== */
    return json({
      success: true,
      message: "Payment verified and registration confirmed",
      registration_id: registration.id,
      ...(invoiceUrl && { razorpay_invoice_url: invoiceUrl }),
    });
  } catch (err: any) {
    console.error("verify-payment-v2 error:", err);
    return json({ error: err.message }, 500);
  }
});

async function upsertUserProfile(supabase: any, registration: any) {
  try {
    const phone = String(registration.mobile_number).replace(/\.0*$/, "");
    if (!/^[0-9]{10}$/.test(phone)) {
      console.warn(`Skipping user_profiles upsert: invalid phone "${phone}"`);
      return;
    }
    // First check if profile already exists with discount marked
    const { data: existing } = await supabase
      .from("user_profiles")
      .select("new_user_discount")
      .eq("phone", phone)
      .single();

    const hasDiscount = registration.discount_amount > 0 || registration.discount_price > 0;
    // Never overwrite new_user_discount back to false if it's already true
    const discountValue = (existing?.new_user_discount === true) ? true : hasDiscount;

    const { error } = await supabase
      .from("user_profiles")
      .upsert(
        {
          phone,
          first_name: registration.name || null,
          city: registration.city || null,
          age: registration.age ? parseInt(String(registration.age)) : null,
          new_user_discount: discountValue,
        },
        { onConflict: "phone", ignoreDuplicates: false }
      );
    if (error) {
      console.error("user_profiles upsert failed:", error.message);
    }
  } catch (e) {
    console.error("user_profiles upsert error:", e);
  }
}

async function fireGSheetWebhook(payload: Record<string, unknown>, webhookUrl: string = GSHEET_WEBHOOK_URL) {
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        registered_at: new Date().toISOString(),
      }),
    });
    if (!res.ok) {
      console.error("GSheet webhook failed:", res.status, await res.text());
    }
  } catch (e) {
    console.error("GSheet webhook error:", e);
  }
}

function fireRegistrationEmail(payload: Record<string, unknown>) {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  fetch(`${supabaseUrl}/functions/v1/send-registration-email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${serviceRoleKey}`,
    },
    body: JSON.stringify(payload),
  }).catch((e) => console.error("Registration email fire-and-forget error:", e));
}

async function sendReceiptSMS(opts: {
  mobile_number: string;
  event_name: string;
  amount_paid: number;
  payment_id: string;
}) {
  const authKey = Deno.env.get("MSG91_AUTH_KEY");
  if (!authKey) return;

  try {
    const mobileRaw = opts.mobile_number.replace(/\.0*$/, "").replace(/\D/g, "");
    if (mobileRaw.length < 10) return;

    const mobile =
      mobileRaw.length === 10
        ? `91${mobileRaw}`
        : mobileRaw.startsWith("91")
          ? mobileRaw
          : `91${mobileRaw.slice(-10)}`;

    const eventName = opts.event_name.replace(/\s+/g, " ").trim().slice(0, 40);
    const amount = Math.round(opts.amount_paid);
    const receiptId = opts.payment_id.slice(-8);
    const amountStr = amount > 0 ? `Rs ${amount}` : "payment";
    const message = `Marzi: ${amountStr} received for ${eventName}. Receipt: ${receiptId}. Thank you!`;
    const sender = (Deno.env.get("MSG91_SENDER_ID") || "MARZI").slice(0, 6);

    const res = await fetch("https://api.msg91.com/api/v2/sendsms", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authkey: authKey.trim(),
      },
      body: JSON.stringify({
        sender,
        route: "4",
        country: "91",
        sms: [{ message, to: [mobile] }],
      }),
    });

    if (!res.ok) {
      console.error("MSG91 SMS failed:", res.status, await res.text());
    }
  } catch (e) {
    console.error("MSG91 SMS error:", e);
  }
}
