import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import Razorpay from "npm:razorpay@2.9.2";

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
      event_id,
      no_of_tickets = 1,
      name,
      mobile_number,
      age,
      city,
      referred_by,
      coupon_code,
      unit_price,
      event_name,
      campaign_name,
      date_of_birth,
      show_in_promoter,
    } = body;

    /* ==========================================================
       VALIDATION
    ========================================================== */
    if (!event_id || !name || !mobile_number) {
      return json({ error: "Missing required fields: event_id, name, mobile_number" }, 400);
    }

    /* ==========================================================
       PROMOTER FAST PATH — always free, skip pricing/payment
       (skipped when show_in_promoter=true → normal paid flow)
    ========================================================== */
    if (campaign_name === "promoter" && !show_in_promoter) {
      const { data: regResult, error: regError } = await supabase.rpc(
        "register_event",
        {
          p_name: String(name).trim(),
          p_mobile_number: String(mobile_number).trim(),
          p_age: age ? parseInt(String(age)) : null,
          p_city: city ? String(city).trim() : null,
          p_event_id: event_id,
          p_no_of_tickets: no_of_tickets,
          p_referred_by: referred_by ? String(referred_by).trim() : null,
          p_coupon_code: null,
          p_coupon_group_id: null,
          p_base_amount: 0,
          p_discount_amount: 0,
          p_final_amount: 0,
          p_status: "active",
        }
      );

      if (regError) throw new Error(`Registration failed: ${regError.message}`);

      // Store date_of_birth and campaign_name
      const updateFields: Record<string, unknown> = { campaign_name: "promoter" };
      if (date_of_birth) updateFields.date_of_birth = date_of_birth;
      if (regResult.registration_id) {
        await supabase
          .from("events_registrations")
          .update(updateFields)
          .eq("id", regResult.registration_id);
      }

      // Upsert user_profiles
      const phoneStr = String(mobile_number).replace(/\.0*$/, "").trim();
      if (/^[0-9]{10}$/.test(phoneStr)) {
        await supabase
          .from("user_profiles")
          .upsert(
            {
              phone: phoneStr,
              first_name: String(name).trim() || null,
              city: city ? String(city).trim() : null,
              age: age ? parseInt(String(age)) : null,
              new_user_discount: false,
            },
            { onConflict: "phone", ignoreDuplicates: false }
          )
          .then(({ error }) => {
            if (error) console.error("user_profiles upsert failed (promoter):", error.message);
          });
      }

      // Fire both GSheet webhooks
      await fireGSheetWebhook(GSHEET_WEBHOOK_URL, {
        event_id: String(event_id),
        name: String(name).trim(),
        mobile_number: String(mobile_number).trim(),
        age: age != null ? String(age) : "",
        city: city ? String(city).trim() : "",
        tickets_count: no_of_tickets,
        payment_status: "free",
        razorpay_order_id: "",
        razorpay_payment_id: "",
        referred_by: referred_by ? String(referred_by).trim() : "",
        amount_paid: 0,
      });

      await fireGSheetWebhook(PROMOTER_GSHEET_WEBHOOK_URL, {
        event_id: String(event_id),
        event_name: event_name || "",
        name: String(name).trim(),
        mobile_number: String(mobile_number).trim(),
        age: age != null ? String(age) : "",
        dob: date_of_birth || "",
        city: city ? String(city).trim() : "",
        referred_by: referred_by ? String(referred_by).trim() : "",
        tickets_count: no_of_tickets,
        payment_status: "free",
        amount_paid: 0,
      });

      // Fire registration email
      fireRegistrationEmail({
        name: String(name).trim(),
        mobile_number: String(mobile_number).trim(),
        age: age ?? null,
        event_id: String(event_id),
        event_name: event_name || null,
        amount_paid: 0,
        tickets_count: no_of_tickets,
      });

      return json({
        success: true,
        free: true,
        amount: 0,
        discount_price: 0,
        registration_id: regResult.registration_id,
      });
    }

    /* ==========================================================
       1. FETCH EVENT (Supabase → Contentful fallback)
    ========================================================== */
    const { data: event, error: eventError } = await supabase
      .from("events")
      .select("price, tickets_sold, no_of_tickets")
      .eq("eventID", event_id)
      .single();

    let pricePerTicket = 0;
    let totalCapacity = 0;

    if (eventError && eventError.code === "PGRST116") {
      console.log(`Event ${event_id} not in Supabase. Fetching from Contentful...`);

      const SPACE_ID = Deno.env.get("CONTENTFUL_SPACE_ID") || "we50i8pu7tl9";
      const ACCESS_TOKEN = Deno.env.get("CONTENTFUL_ACCESS_TOKEN") || "lskya9YahGJmubkW1b9IcABg4QdMdyySUeKz2GwsTkw";
      const SCOPE_URL = `https://cdn.contentful.com/spaces/${SPACE_ID}/environments/master/entries?content_type=event&include=2&order=fields.eventId`;

      const contentfulRes = await fetch(SCOPE_URL, {
        headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
      });

      if (contentfulRes.ok) {
        const contentfulData = await contentfulRes.json();
        const match = contentfulData.items.find(
          (item: any) =>
            String(item.fields.eventId) === String(event_id) ||
            String(item.fields.id) === String(event_id)
        );

        if (match) {
          const fields = match.fields;
          const priceRaw = fields.price || fields.cost || fields.amount || fields.ticketPrice || 0;
          const price = Number(priceRaw) || 0;
          const tickets = Number(fields.numberOfTickets || fields.noOfTickets) || 100;

          const { error: createError } = await supabase
            .from("events")
            .upsert(
              { eventID: event_id, price, no_of_tickets: tickets, tickets_sold: 0 },
              { onConflict: "eventID" }
            );

          if (createError) throw new Error("Event found in Contentful but DB sync failed");
          pricePerTicket = price;
          totalCapacity = tickets;
        } else if (unit_price) {
          pricePerTicket = unit_price;
          totalCapacity = 100;
        } else {
          throw new Error("Event not found in Supabase or Contentful");
        }
      } else {
        throw new Error("Failed to fetch from Contentful");
      }
    } else if (eventError) {
      throw new Error("Database error fetching event");
    } else {
      pricePerTicket = event.price !== null ? event.price : (unit_price || 1000);
      totalCapacity = event.no_of_tickets || 0;
    }

    /* ==========================================================
       2. CHECK TICKET AVAILABILITY
    ========================================================== */
    const { data: soldData } = await supabase
      .from("events_registrations")
      .select("no_of_tickets")
      .eq("event_id", event_id)
      .eq("payment_status", "paid");

    const currentSold = (soldData || []).reduce(
      (sum: number, r: any) => sum + (r.no_of_tickets || 0),
      0
    );

    if (no_of_tickets > totalCapacity - currentSold) {
      return json({ error: "Not enough tickets available" }, 400);
    }

    /* ==========================================================
       3. FIRST-TIME USER DISCOUNT
    ========================================================== */
    let firstTimeDiscount = 0;
    let isFirstTimeUser = false;

    if (mobile_number) {
      const phoneStr = String(mobile_number).replace(/\.0*$/, "").trim();

      const { data: profile } = await supabase
        .from("user_profiles")
        .select("new_user_discount")
        .eq("phone", phoneStr)
        .single();

      if (!profile || profile.new_user_discount === false) {
        isFirstTimeUser = true;
        firstTimeDiscount = 500;

        // Mark discount as used immediately to prevent race conditions
        // and ensure it's recorded for both free and paid paths
        const { error: markError } = await supabase
          .from("user_profiles")
          .upsert(
            {
              phone: phoneStr,
              first_name: String(name).trim() || null,
              city: city ? String(city).trim() : null,
              age: age ? parseInt(String(age)) : null,
              new_user_discount: true,
            },
            { onConflict: "phone", ignoreDuplicates: false }
          );
        if (markError) {
          console.error("Failed to mark new_user_discount:", markError.message);
          // If we can't mark it, don't give the discount (safety)
          isFirstTimeUser = false;
          firstTimeDiscount = 0;
        }
      }
    }

    /* ==========================================================
       4. FETCH GST PERCENTAGE FROM platform_config
    ========================================================== */
    let gstPercentage = 18; // default fallback
    const { data: gstConfig } = await supabase
      .from("platform_config")
      .select("value")
      .eq("key", "gst_percentage")
      .single();

    if (gstConfig?.value != null) {
      const parsed = Number(gstConfig.value);
      if (!isNaN(parsed)) gstPercentage = parsed;
    }

    /* ==========================================================
       5. CALCULATE BASE AMOUNT
       Price in DB is base price (tax not included).
    ========================================================== */
    const baseAmount = Math.round(pricePerTicket * no_of_tickets);

    /* ==========================================================
       6. COUPON VALIDATION (if provided)
       Coupon discount is applied on the base (ex-tax) amount.
    ========================================================== */
    let couponDiscount = 0;
    let couponGroupId: string | null = null;

    if (coupon_code) {
      const { data: couponResult, error: couponError } = await supabase.rpc(
        "validate_coupon",
        { p_coupon_code: coupon_code, p_event_id: String(event_id) }
      );

      if (couponError) throw new Error("Coupon validation failed");

      if (!couponResult.valid) {
        return json({ error: couponResult.error }, 400);
      }

      couponGroupId = couponResult.group_id;

      if (couponResult.discount_type === "percentage") {
        couponDiscount = Math.floor(baseAmount * couponResult.discount / 100);
      } else {
        couponDiscount = couponResult.discount;
      }
    }

    /* ==========================================================
       7. CALCULATE FINAL AMOUNT
       Discount first, then tax on discounted amount.
       e.g. base=800, 50% discount → 400, tax=18% of 400=72, final=472
    ========================================================== */
    const totalDiscount = firstTimeDiscount + couponDiscount;
    const discountedBase = Math.max(baseAmount - totalDiscount, 0);
    const taxAmount = Math.round((discountedBase * gstPercentage) / 100);
    const finalAmount = discountedBase + taxAmount;

    console.log(
      `Price calc: base=${baseAmount}, tax=${taxAmount}, gst=${gstPercentage}%, firstTime=${firstTimeDiscount}, coupon=${couponDiscount}, discountedBase=${discountedBase}, final=${finalAmount}`
    );

    /* ==========================================================
       6A. FREE PATH (final amount is 0)
    ========================================================== */
    if (finalAmount === 0) {
      const { data: regResult, error: regError } = await supabase.rpc(
        "register_event",
        {
          p_name: String(name).trim(),
          p_mobile_number: String(mobile_number).trim(),
          p_age: age ? parseInt(String(age)) : null,
          p_city: city ? String(city).trim() : null,
          p_event_id: event_id,
          p_no_of_tickets: no_of_tickets,
          p_referred_by: referred_by ? String(referred_by).trim() : null,
          p_coupon_code: coupon_code || null,
          p_coupon_group_id: couponGroupId,
          p_base_amount: baseAmount,
          p_discount_amount: totalDiscount,
          p_final_amount: 0,
          p_status: "active",
        }
      );

      if (regError) throw new Error(`Registration failed: ${regError.message}`);

      // Store date_of_birth and campaign_name if provided
      const freeUpdateFields: Record<string, unknown> = {};
      if (date_of_birth) freeUpdateFields.date_of_birth = date_of_birth;
      if (campaign_name) freeUpdateFields.campaign_name = campaign_name;
      if (Object.keys(freeUpdateFields).length > 0 && regResult.registration_id) {
        await supabase
          .from("events_registrations")
          .update(freeUpdateFields)
          .eq("id", regResult.registration_id);
      }

      // Ensure user_profiles exists for free-path users who weren't first-time
      const phoneStr = String(mobile_number).replace(/\.0*$/, "").trim();
      if (/^[0-9]{10}$/.test(phoneStr) && !isFirstTimeUser) {
        const { error: profileError } = await supabase
          .from("user_profiles")
          .upsert(
            {
              phone: phoneStr,
              first_name: String(name).trim() || null,
              city: city ? String(city).trim() : null,
              age: age ? parseInt(String(age)) : null,
              new_user_discount: false,
            },
            { onConflict: "phone", ignoreDuplicates: false }
          );
        if (profileError) {
          console.error("user_profiles upsert failed (free path):", profileError.message);
        }
      }

      await fireGSheetWebhook(GSHEET_WEBHOOK_URL, {
        event_id: String(event_id),
        name: String(name).trim(),
        mobile_number: String(mobile_number).trim(),
        age: age != null ? String(age) : "",
        city: city ? String(city).trim() : "",
        tickets_count: no_of_tickets,
        payment_status: "free",
        razorpay_order_id: "",
        razorpay_payment_id: "",
        referred_by: referred_by ? String(referred_by).trim() : "",
        amount_paid: 0,
      });

      // Fire promoter GSheet webhook if campaign is promoter
      if (campaign_name === "promoter") {
        await fireGSheetWebhook(PROMOTER_GSHEET_WEBHOOK_URL, {
          event_id: String(event_id),
          event_name: event_name || "",
          name: String(name).trim(),
          mobile_number: String(mobile_number).trim(),
          age: age != null ? String(age) : "",
          dob: date_of_birth || "",
          city: city ? String(city).trim() : "",
          referred_by: referred_by ? String(referred_by).trim() : "",
          tickets_count: no_of_tickets,
          payment_status: "free",
          amount_paid: 0,
        });
      }

      // Fire registration email (fire-and-forget)
      fireRegistrationEmail({
        name: String(name).trim(),
        mobile_number: String(mobile_number).trim(),
        age: age ?? null,
        event_id: String(event_id),
        event_name: event_name || null,
        amount_paid: 0,
        tickets_count: no_of_tickets,
      });

      return json({
        success: true,
        free: true,
        amount: 0,
        discount_price: totalDiscount,
        registration_id: regResult.registration_id,
      });
    }

    /* ==========================================================
       6B. PAID PATH — Create registration + Razorpay order
    ========================================================== */
    const { data: regResult, error: regError } = await supabase.rpc(
      "register_event",
      {
        p_name: String(name).trim(),
        p_mobile_number: String(mobile_number).trim(),
        p_age: age ? parseInt(String(age)) : null,
        p_city: city ? String(city).trim() : null,
        p_event_id: event_id,
        p_no_of_tickets: no_of_tickets,
        p_referred_by: referred_by ? String(referred_by).trim() : null,
        p_coupon_code: coupon_code || null,
        p_coupon_group_id: couponGroupId,
        p_base_amount: baseAmount,
        p_discount_amount: totalDiscount,
        p_final_amount: finalAmount,
        p_status: "pending",
      }
    );

    if (regError) throw new Error(`Registration failed: ${regError.message}`);

    const registrationId = regResult.registration_id;

    // Store date_of_birth and campaign_name if provided (paid path)
    const paidUpdateFields: Record<string, unknown> = {};
    if (date_of_birth) paidUpdateFields.date_of_birth = date_of_birth;
    if (campaign_name) paidUpdateFields.campaign_name = campaign_name;
    if (Object.keys(paidUpdateFields).length > 0 && registrationId) {
      await supabase
        .from("events_registrations")
        .update(paidUpdateFields)
        .eq("id", registrationId);
    }

    const razorpay = new Razorpay({
      key_id: Deno.env.get("RAZORPAY_KEY_ID")!,
      key_secret: Deno.env.get("RAZORPAY_KEY_SECRET")!,
    });

    const amountInPaise = finalAmount * 100;
    let orderId: string;
    let razorpayInvoiceId: string | null = null;
    let razorpayInvoiceUrl: string | null = null;

    const expireBy = Math.floor(Date.now() / 1000) + 24 * 60 * 60;

    try {
      const invoice = (await razorpay.invoices.create({
        type: "invoice",
        description: `Event registration – ${event_id}`,
        customer: {
          name: (String(name) || "Customer").slice(0, 255),
          contact:
            (String(mobile_number) || "").replace(/\D/g, "").slice(0, 15) ||
            "0000000000",
          email: "noreply@marzi.in",
        },
        line_items: [
          {
            name: "Event Registration",
            description: `Event ID: ${event_id}`,
            amount: amountInPaise,
            currency: "INR",
            quantity: 1,
          },
        ],
        currency: "INR",
        expire_by: expireBy,
        sms_notify: false,
        email_notify: false,
        notes: {
          event_id: String(event_id),
          name: (String(name) || "").slice(0, 100),
          phone: (String(mobile_number) || "").slice(0, 20),
        },
      })) as { id?: string; order_id?: string; short_url?: string };

      if (invoice?.id) {
        razorpayInvoiceId = invoice.id;
        razorpayInvoiceUrl = invoice.short_url || null;
      }

      if (invoice?.order_id) {
        orderId = invoice.order_id;
      } else if (razorpayInvoiceId) {
        const keyId = Deno.env.get("RAZORPAY_KEY_ID") ?? "";
        const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET") ?? "";
        const auth = btoa(`${keyId}:${keySecret}`);
        const issueRes = await fetch(
          `https://api.razorpay.com/v1/invoices/${razorpayInvoiceId}/issue`,
          {
            method: "POST",
            headers: {
              Authorization: `Basic ${auth}`,
              "Content-Type": "application/json",
            },
          }
        );
        if (!issueRes.ok) {
          throw new Error(`Invoice issue failed: ${issueRes.status}`);
        }
        const issued = (await issueRes.json()) as {
          order_id?: string;
          short_url?: string;
        };
        if (issued?.order_id) {
          orderId = issued.order_id;
          if (issued.short_url) razorpayInvoiceUrl = issued.short_url;
        } else {
          throw new Error("Invoice issued but no order_id");
        }
      } else {
        throw new Error("Invoice created but no id or order_id");
      }
    } catch (invoiceErr: unknown) {
      console.warn(
        "Invoice failed, falling back to order:",
        invoiceErr instanceof Error ? invoiceErr.message : invoiceErr
      );
      const order = await razorpay.orders.create({
        amount: amountInPaise,
        currency: "INR",
        receipt: `receipt_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        notes: {
          event_id: String(event_id),
          name: String(name) || "",
          phone: String(mobile_number) || "",
        },
      });
      if (!order?.id) {
        await supabase.rpc("release_held_coupon", {
          p_registration_id: registrationId,
        });
        throw new Error("Razorpay order creation failed");
      }
      orderId = order.id;
    }

    const updatePayload: Record<string, unknown> = {
      razorpay_order_id: orderId,
    };
    if (razorpayInvoiceId) updatePayload.razorpay_invoice_id = razorpayInvoiceId;
    if (razorpayInvoiceUrl)
      updatePayload.razorpay_invoice_url = razorpayInvoiceUrl;

    await supabase
      .from("events_registrations")
      .update(updatePayload)
      .eq("id", registrationId);

    return json({
      success: true,
      order_id: orderId,
      amount: amountInPaise,
      currency: "INR",
      key_id: Deno.env.get("RAZORPAY_KEY_ID"),
      registration_id: registrationId,
      ...(razorpayInvoiceId && { invoice_id: razorpayInvoiceId }),
      ...(razorpayInvoiceUrl && { invoice_url: razorpayInvoiceUrl }),
      prefill: { name, contact: mobile_number, email: null },
    });
  } catch (err: any) {
    console.error("event-registration-check error:", err);
    return json({ error: err.message }, 500);
  }
});

async function fireGSheetWebhook(webhookUrl: string, payload: Record<string, unknown>) {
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
