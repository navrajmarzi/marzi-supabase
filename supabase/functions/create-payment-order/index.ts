import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import Razorpay from "npm:razorpay@2.9.2";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );

    // Get Request Body
    const { event_id, no_of_tickets, mobile_number, name, age, city, coupon_code, unit_price, referred_by } = await req.json();

    if (!event_id || !no_of_tickets) {
      return new Response(JSON.stringify({ error: 'Missing event_id or no_of_tickets' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // --- New User Discount Logic ---
    let discountAmount = 0;
    if (mobile_number) {
      console.log(`Checking discount eligibility for ${mobile_number}`);
      const { data: profile } = await supabase
        .from('user_profiles')
        .select('new_user_discount')
        .eq('phone', mobile_number)
        .single();

      // If no profile exists OR new_user_discount is false (available), give discount
      if (!profile || profile.new_user_discount === false) {
        console.log("User eligible for first-time discount.");
        discountAmount = 500;
      } else {
        console.log("User already used first-time discount.");
      }
    }

    // 1. Fetch Event Price & Details
    const { data: event, error: eventError } = await supabase
      .from('events')
      .select('price, tickets_sold, no_of_tickets')
      .eq('eventID', event_id)
      .single();

    let pricePerTicket = 0;
    let totalCapacity = 0;

    if (eventError && eventError.code === 'PGRST116') {
      // Event not found in DB - Contentful Sync Logic
      console.log(`Event ${event_id} not found in Supabase. Attempting fetch from Contentful...`);

      const SPACE_ID = Deno.env.get('CONTENTFUL_SPACE_ID') || 'we50i8pu7tl9';
      const ACCESS_TOKEN = Deno.env.get('CONTENTFUL_ACCESS_TOKEN') || 'lskya9YahGJmubkW1b9IcABg4QdMdyySUeKz2GwsTkw';
      const SCOPE_URL = `https://cdn.contentful.com/spaces/${SPACE_ID}/environments/master/entries?content_type=event&include=2&order=fields.eventId`;

      const contentfulRes = await fetch(SCOPE_URL, {
        headers: { 'Authorization': `Bearer ${ACCESS_TOKEN}` }
      });

      if (contentfulRes.ok) {
        const contentfulData = await contentfulRes.json();
        const match = contentfulData.items.find((item: any) =>
          String(item.fields.eventId) === String(event_id) ||
          String(item.fields.id) === String(event_id)
        );

        if (match) {
          const fields = match.fields;
          const priceRaw = fields.price || fields.cost || fields.amount || fields.ticketPrice || 0;
          const price = Number(priceRaw) || 0;
          const tickets = Number(fields.numberOfTickets || fields.noOfTickets) || 100;

          const { error: createError } = await supabase
            .from('events')
            .upsert({
              eventID: event_id,
              price: price,
              no_of_tickets: tickets,
              tickets_sold: 0
            }, { onConflict: 'eventID' });

          if (createError) throw new Error("Event found in Contentful but db sync failed");
          pricePerTicket = price;
          totalCapacity = tickets;
        } else if (unit_price) {
          // Fallback to unit_price if provided
          pricePerTicket = unit_price;
          totalCapacity = 100;
        } else throw new Error("Event not found in Supabase or Contentful");
      } else throw new Error("Failed to fetch from Contentful");
    } else if (eventError) {
      throw new Error("Database error fetching event");
    } else {
      pricePerTicket = event.price !== null ? event.price : (unit_price || 1000);
      totalCapacity = event.no_of_tickets || 0;
    }

    // 2. Check Availability
    const { data: soldData } = await supabase
      .from('events_registrations')
      .select('no_of_tickets')
      .eq('event_id', event_id)
      .eq('payment_status', 'paid');

    const currentSold = (soldData || []).reduce((sum, record) => sum + (record.no_of_tickets || 0), 0);
    if (no_of_tickets > (totalCapacity - currentSold)) {
      return new Response(JSON.stringify({ error: 'Not enough tickets available' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 3. Calculate Final Amount
    const finalPricePerTicket = Number(pricePerTicket);
    const totalBaseAmount = finalPricePerTicket * no_of_tickets;
    const finalAmount = Math.max(totalBaseAmount - discountAmount, 0);
    const amountInPaise = finalAmount * 100;

    // 4. Create Razorpay Invoice (dashboard + SMS link); ensure we get order_id for checkout/verify
    const razorpay = new Razorpay({
      key_id: Deno.env.get('RAZORPAY_KEY_ID')!,
      key_secret: Deno.env.get('RAZORPAY_KEY_SECRET')!,
    });

    let orderId: string;
    let razorpayInvoiceId: string | null = null;
    let razorpayInvoiceUrl: string | null = null;

    const expireBy = Math.floor(Date.now() / 1000) + 24 * 60 * 60; // 24h, Unix seconds

    try {
      const invoicePayload = {
        type: "invoice",
        description: `Event registration – ${event_id}`,
        customer: {
          name: (name || "Customer").slice(0, 255),
          contact: (mobile_number || "").replace(/\D/g, "").slice(0, 15) || "0000000000",
          email: "noreply@marzi.in"
        },
        line_items: [{
          name: "Event Registration",
          description: `Event ID: ${event_id}`,
          amount: amountInPaise,
          currency: "INR",
          quantity: 1
        }],
        currency: "INR",
        expire_by: expireBy,
        sms_notify: false,
        email_notify: false,
        notes: {
          event_id: event_id,
          name: (name || "").slice(0, 100),
          phone: (mobile_number || "").slice(0, 20)
        }
      };

      const invoice = await razorpay.invoices.create(invoicePayload) as {
        id?: string;
        order_id?: string;
        short_url?: string;
        status?: string;
      };

      if (invoice?.id) {
        razorpayInvoiceId = invoice.id;
        razorpayInvoiceUrl = invoice.short_url || null;
      }

      if (invoice?.order_id) {
        orderId = invoice.order_id;
        console.log(`Invoice created: ${razorpayInvoiceId}, order_id: ${orderId}`);
      } else if (razorpayInvoiceId) {
        // Invoice created but no order_id (e.g. draft) – issue it to get order_id
        const keyId = Deno.env.get('RAZORPAY_KEY_ID') ?? '';
        const keySecret = Deno.env.get('RAZORPAY_KEY_SECRET') ?? '';
        const auth = btoa(`${keyId}:${keySecret}`);
        const issueRes = await fetch(
          `https://api.razorpay.com/v1/invoices/${razorpayInvoiceId}/issue`,
          {
            method: 'POST',
            headers: {
              'Authorization': `Basic ${auth}`,
              'Content-Type': 'application/json',
            },
          }
        );
        if (!issueRes.ok) {
          const errText = await issueRes.text();
          throw new Error(`Invoice issue failed: ${issueRes.status} ${errText}`);
        }
        const issued = await issueRes.json() as { order_id?: string; short_url?: string };
        if (issued?.order_id) {
          orderId = issued.order_id;
          if (issued.short_url) razorpayInvoiceUrl = issued.short_url;
          console.log(`Invoice issued: ${razorpayInvoiceId}, order_id: ${orderId}`);
        } else {
          throw new Error("Invoice issued but no order_id in response");
        }
      } else {
        throw new Error("Invoice created but no id or order_id");
      }
    } catch (invoiceErr: unknown) {
      console.warn("Razorpay invoice failed, using order:", invoiceErr instanceof Error ? invoiceErr.message : invoiceErr);
      const order = await razorpay.orders.create({
        amount: amountInPaise,
        currency: "INR",
        receipt: `receipt_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        notes: {
          event_id: event_id,
          user_id: "guest",
          name: name || "",
          phone: mobile_number || ""
        }
      });
      if (!order?.id) throw new Error("Razorpay order creation failed");
      orderId = order.id;
    }

    // 5. Create Pending Registration (store invoice id/url when present)
    const insertPayload: Record<string, unknown> = {
      event_id,
      no_of_tickets,
      mobile_number,
      name,
      age: age ? parseInt(age) : null,
      city,
      coupon_code,
      referred_by: typeof referred_by === 'string' ? referred_by.trim() || null : null,
      razorpay_order_id: orderId,
      payment_status: 'pending',
      amount_paid: finalAmount,
      discount_price: discountAmount
    };
    if (razorpayInvoiceId) insertPayload.razorpay_invoice_id = razorpayInvoiceId;
    if (razorpayInvoiceUrl) insertPayload.razorpay_invoice_url = razorpayInvoiceUrl;

    const { data: registration, error: regError } = await supabase
      .from('events_registrations')
      .insert(insertPayload)
      .select()
      .single();

    if (regError) throw new Error("Failed to create registration record");

    return new Response(JSON.stringify({
      success: true,
      order_id: orderId,
      amount: amountInPaise,
      currency: "INR",
      key_id: Deno.env.get('RAZORPAY_KEY_ID'),
      registration_id: registration.id,
      ...(razorpayInvoiceId && { invoice_id: razorpayInvoiceId }),
      ...(razorpayInvoiceUrl && { invoice_url: razorpayInvoiceUrl }),
      prefill: { name, contact: mobile_number, email: null }
    }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (err: any) {
    console.error(err);
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
