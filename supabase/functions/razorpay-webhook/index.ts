import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { crypto } from "jsr:@std/crypto/crypto";

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-razorpay-signature',
};

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const secret = Deno.env.get('RAZORPAY_WEBHOOK_SECRET');
        if (!secret) {
            throw new Error("Webhook secret not configured");
        }

        const signature = req.headers.get("x-razorpay-signature");
        if (!signature) {
            return new Response("Missing signature", { status: 400 });
        }

        const bodyText = await req.text();

        console.log("Webhook received. Verifying signature...");

        // Verify Signature
        const encoder = new TextEncoder();
        const key = await crypto.subtle.importKey(
            "raw",
            encoder.encode(secret),
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["verify"]
        );

        let signatureBytes;
        try {
            signatureBytes = hexToBytes(signature);
        } catch (e) {
            console.error("Hex decoding failed:", e);
            return new Response("Invalid signature format", { status: 400 });
        }

        const verified = await crypto.subtle.verify(
            "HMAC",
            key,
            signatureBytes,
            encoder.encode(bodyText)
        );

        if (!verified) {
            console.error("Signature verification failed");
            return new Response(JSON.stringify({
                error: "Invalid Signature",
                message: "The signature provided by Razorpay did not match the computed signature.",
                hint: "Check RAZORPAY_WEBHOOK_SECRET in Supabase Secrets vs Razorpay Dashboard."
            }), {
                status: 401,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        console.log("Signature Verified. Parsing event...");

        const event = JSON.parse(bodyText);

        if (event.event === "payment.captured") {
            const payment = event.payload.payment.entity;
            const order_id = payment.order_id;
            const amount_paid = payment.amount / 100;

            console.log(`Processing payment.captured for Order ${order_id}`);

            // Initialize Supabase Admin Client
            const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
            if (!serviceKey) {
                console.error("SUPABASE_SERVICE_ROLE_KEY missing!");
                throw new Error("Service Key missing");
            }

            const supabase = createClient(
                Deno.env.get('SUPABASE_URL') ?? '',
                serviceKey
            );

            // Update Database
            const { error } = await supabase
                .from('events_registrations')
                .update({
                    status: 'active',
                    payment_status: 'paid',
                    amount_paid: amount_paid,
                    razorpay_payment_id: payment.id
                })
                .eq('razorpay_order_id', order_id);

            if (error) {
                console.error("DB update failed:", error);
                throw error;
            }
            console.log(`DB Update Success: Order ${order_id} marked as paid.`);
        } else {
            console.log(`Ignoring event type: ${event.event}`);
        }

        return new Response(JSON.stringify({ status: "ok" }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });

    } catch (err: any) {
        console.error("Webhook Error:", err);
        return new Response(JSON.stringify({ error: err.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
    }
});

// Helper: Convert Hex String to Uint8Array safely
function hexToBytes(hex: string) {
    if (!hex || hex.length % 2 !== 0) {
        throw new Error("Invalid hex string");
    }
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
    }
    return bytes;
}
