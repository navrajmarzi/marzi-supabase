// Setup type definitions for built-in Supabase Runtime APIs
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from 'jsr:@supabase/supabase-js@2'

Deno.serve(async (req) => {
  try {
    // Only allow POST requests
    if (req.method !== 'POST') {
      return new Response(
        JSON.stringify({ error: 'Method not allowed. Use POST.' }),
        { status: 405, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );

    // Parse the incoming JSON body
    const body = await req.json();

    // Optional: Validate required fields (adjust as needed)
    const requiredFields = ['name', 'city', 'mobile', 'message', 'age'];
    for (const field of requiredFields) {
      if (!body[field]) {
        return new Response(
          JSON.stringify({ error: `Missing required field: ${field}` }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }

    // Insert into the 'leads' table
    const { data, error } = await supabase
      .from('leads')
      .insert({
        name:    body.name,
        city:    body.city,
        mobile:  body.mobile,
        message: body.message,
        age:     body.age,
        // created_at is automatically handled by Supabase if you have a default value
      })
      .select()
      .single(); // returns the inserted row

    if (error) {
      throw error;
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: 'Lead created successfully',
        data
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        status: 201,
      }
    );

  } catch (err) {
    console.error(err);
    return new Response(
      JSON.stringify({
        error: 'Internal server error',
        message: err?.message ?? err
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        status: 500
      }
    );
  }
});
