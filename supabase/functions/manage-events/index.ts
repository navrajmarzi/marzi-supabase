// Setup type definitions for built-in Supabase Runtime APIs
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from 'jsr:@supabase/supabase-js@2'

Deno.serve(async (req) => {
  try {
    const url = new URL(req.url);
    const method = req.method;

    // ─── Parse path ───
    let pathname = url.pathname.trim();

    // Remove function name prefix if present (case-insensitive)
    let path = pathname.replace(/^\/functions\/v1\/manage-events\/?/i, '');
    path = path.replace(/^\/manage-events\/?/i, '');

    // Normalize
    path = path.replace(/^\/+|\/+$/g, '').trim();

    const parts = path
      ? path.split('/').map(p => p.trim()).filter(p => p !== '')
      : [];

    const isRoot = parts.length === 0;

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      {
        global: { headers: { Authorization: req.headers.get('Authorization') || '' } }
      }
    );

    // ─── GET ALL ───────────────────────────────────────────────
    if (method === 'GET' && isRoot) {
      const { data, error, count } = await supabase
        .from('events')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false });

      if (error) throw error;

      return new Response(
        JSON.stringify({
          success: true,
          count: count ?? 0,
          data: data ?? []
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // ─── GET SINGLE ────────────────────────────────────────────
    if (method === 'GET' && !isRoot && parts.length === 1) {
      const eventIDStr = parts[0];
      const eventID = Number(eventIDStr);

      if (isNaN(eventID) || !Number.isInteger(eventID) || eventID <= 0) {
        return new Response(
          JSON.stringify({
            error: 'Invalid eventID (must be a positive integer)'
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const { data, error } = await supabase
        .from('events')
        .select('*')
        .eq('eventID', eventID)
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        return new Response(
          JSON.stringify({ error: 'Event not found' }),
          { status: 404, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({ success: true, data }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // ─── POST (upsert) ─────────────────────────────────────────
    if (method === 'POST' && isRoot) {
      const body = await req.json();

      // Validate eventID (primary key, mandatory)
      if (body.eventID == null || body.eventID === '') {
        return new Response(
          JSON.stringify({
            error: 'eventID is required (primary key)'
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const providedEventID = Number(body.eventID);

      if (isNaN(providedEventID) || !Number.isInteger(providedEventID) || providedEventID <= 0) {
        return new Response(
          JSON.stringify({
            error: 'eventID must be a positive integer (primary key)'
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (body.no_of_tickets == null) {
        return new Response(
          JSON.stringify({ error: 'no_of_tickets is required' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const row = {
        eventID: providedEventID,
        no_of_tickets: Number(body.no_of_tickets),
        tickets_sold: body.tickets_sold != null ? Number(body.tickets_sold) : 0,
        // created_at, updated_at → handled by Supabase if defaulted
      };

      // Upsert: insert if eventID doesn't exist, update if it does
      const { data, error } = await supabase
        .from('events')
        .upsert(row, { onConflict: 'eventID' })
        .select()
        .single();

      if (error) {
        throw error;
      }

      return new Response(
        JSON.stringify({
          success: true,
          data,
          message: data ? 'Event created or updated successfully' : 'Event processed'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Fallback
    return new Response(
      JSON.stringify({ error: 'Not found or method not allowed' }),
      { status: 405, headers: { 'Content-Type': 'application/json' } }
    );

  } catch (err: any) {
    console.error(err);
    return new Response(
      JSON.stringify({
        error: 'Internal server error',
        message: err?.message || 'Unknown error'
      }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
});
