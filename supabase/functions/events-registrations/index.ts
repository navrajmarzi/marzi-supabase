// Setup type definitions for built-in Supabase Runtime APIs
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from 'jsr:@supabase/supabase-js@2'

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      {
        global: {
          headers: { Authorization: req.headers.get('Authorization') || '' },
        },
      }
    );

    // ——— GET: list registrations or tickets sold ———
    if (req.method === 'GET') {
      const url = new URL(req.url);
      const eventIdParam = url.searchParams.get('event_id');
      const ticketsSold = url.searchParams.get('tickets_sold') === 'true' || url.searchParams.get('summary') === 'tickets_sold';

      // GET ?event_id=X&tickets_sold=true (or summary=tickets_sold) → sum of no_of_tickets for event
      if (ticketsSold && eventIdParam !== null && eventIdParam !== '') {
        const eventId = parseInt(eventIdParam, 10);
        if (!Number.isInteger(eventId) || eventId <= 0) {
          return json({ error: 'event_id must be a positive integer' }, 400);
        }
        const { data: rows, error } = await supabase
          .from('events_registrations')
          .select('no_of_tickets')
          .eq('event_id', eventId)
          .eq('payment_status', 'paid');
        if (error) throw error;

        const tickets_sold = (rows ?? []).reduce((sum, r) => sum + (Number(r?.no_of_tickets) || 0), 0);

        // Fetch Price (Manual Look up)
        let { data: eventData } = await supabase
          .from('events')
          .select('price')
          .eq('eventID', eventId)
          .single();

        // Auto-create/Sync if missing (Self-Healing from Contentful)
        if (!eventData) {
          console.log(`Event ${eventId} missing in DB. Fetching from Contentful...`);

          try {
            // Contentful Config (Fallbacks used if env vars missing, matching routes.ts)
            const SPACE_ID = Deno.env.get('CONTENTFUL_SPACE_ID') || 'we50i8pu7tl9';
            const ACCESS_TOKEN = Deno.env.get('CONTENTFUL_ACCESS_TOKEN') || 'lskya9YahGJmubkW1b9IcABg4QdMdyySUeKz2GwsTkw';
            const SCOPE_URL = `https://cdn.contentful.com/spaces/${SPACE_ID}/environments/master/entries?content_type=event&include=2&order=fields.eventId`;

            const contentfulRes = await fetch(SCOPE_URL, {
              headers: { 'Authorization': `Bearer ${ACCESS_TOKEN}` }
            });

            if (contentfulRes.ok) {
              const contentfulData = await contentfulRes.json();
              // Find the matching event by eventId field
              const match = contentfulData.items.find((item: any) =>
                String(item.fields.eventId) === String(eventId) ||
                String(item.fields.id) === String(eventId)
              );

              if (match) {
                const fields = match.fields;
                const priceRaw = fields.price || fields.cost || fields.amount || fields.ticketPrice || 0;
                const price = Number(priceRaw) || 0;
                const name = fields.eventName || fields.name || `Event ${eventId}`;
                const tickets = Number(fields.numberOfTickets || fields.noOfTickets) || 100;

                console.log(`Found in Contentful: ${name} @ ${price}`);

                const { data: newEvent, error: createError } = await supabase
                  .from('events')
                  .upsert({
                    eventID: eventId,
                    price: price,
                    no_of_tickets: tickets
                  }, { onConflict: 'eventID' })
                  .select('price')
                  .single();

                if (!createError && newEvent) {
                  eventData = newEvent;
                } else {
                  console.error("Failed to sync event to DB:", createError);
                }
              } else {
                console.warn(`Event ${eventId} not found in Contentful data.`);
              }
            } else {
              console.error("Contentful API Error:", await contentfulRes.text());
            }

            if (!eventData) {
              console.log("Using default fallback for creation.");
              const { data: fallbackEvent } = await supabase
                .from('events')
                .upsert({ eventID: eventId, price: 0 }, { onConflict: 'eventID' })
                .select('price')
                .single();
              eventData = fallbackEvent;
            }

          } catch (err) {
            console.error("Error fetching from Contentful:", err);
          }
        }

        return json({
          event_id: eventId,
          tickets_sold,
          price: eventData?.price ?? 0
        });
      }

      // GET ?event_id=X → all registrations for that event
      if (eventIdParam !== null && eventIdParam !== '') {
        const eventId = parseInt(eventIdParam, 10);
        if (!Number.isInteger(eventId) || eventId <= 0) {
          return json({ error: 'event_id must be a positive integer' }, 400);
        }
        const { data, error } = await supabase
          .from('events_registrations')
          .select('*')
          .eq('event_id', eventId)
          .order('created_at', { ascending: false });
        if (error) throw error;
        return json({ registrations: data ?? [] });
      }

      // GET (no params) → all registrations
      const { data, error } = await supabase
        .from('events_registrations')
        .select('*')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return json({ registrations: data ?? [] });
    }

    // ——— POST: create registration ———
    const body = await req.json();

    // Required fields validation
    const requiredFields = ['name', 'mobile_number', 'event_id'];
    for (const field of requiredFields) {
      if (!body[field]) {
        return json({ error: `Missing required field: ${field}` }, 400);
      }
    }

    // Optional but recommended: basic type/format checks
    if (typeof body.event_id !== 'number' || body.event_id <= 0) {
      return json({ error: 'event_id must be a positive integer' }, 400);
    }

    if (body.age && (typeof body.age !== 'number' || !Number.isInteger(body.age))) {
      return json({ error: 'age must be an integer' }, 400);
    }

    if (body.no_of_tickets && (typeof body.no_of_tickets !== 'number' || !Number.isInteger(body.no_of_tickets) || body.no_of_tickets < 1)) {
      return json({ error: 'no_of_tickets must be a positive integer' }, 400);
    }

    // Prepare data for insertion
    const registrationData = {
      name: body.name?.trim(),
      mobile_number: body.mobile_number,           // may be number or string
      age: body.age ?? null,
      city: body.city?.trim() ?? null,
      event_id: body.event_id,
      no_of_tickets: body.no_of_tickets ?? 1,
      coupon_code: body.coupon_code?.trim() ?? null,
      referred_by: typeof body.referred_by === 'string' ? body.referred_by.trim() || null : null,
      // Payment Details
      razorpay_order_id: body.razorpay_order_id ?? null,
      razorpay_payment_id: body.razorpay_payment_id ?? null,
      razorpay_signature: body.razorpay_signature ?? null,
      payment_status: body.payment_status ?? 'pending',
      amount_paid: body.amount_paid ?? 0,
      discount_price: body.discount_price ?? 0,
    };

    // Insert into events_registrations
    const { data, error } = await supabase
      .from('events_registrations')
      .insert(registrationData)
      .select()
      .single();

    if (error) {
      throw error;
    }

    return json({
      success: true,
      message: 'Registration successful',
      registration: data,
    }, 201);
  } catch (err: any) {
    console.error('Registration error:', err);

    let errorMessage = 'Internal server error';
    if (err.code === '23505') {
      errorMessage = 'Duplicate entry (possibly unique constraint violation)';
    } else if (err.code === '23503') {
      errorMessage = 'Invalid event_id - event does not exist';
    } else if (err.message) {
      errorMessage = err.message;
    }

    return json({
      error: 'Failed to register',
      message: errorMessage,
    }, 500);
  }
});
