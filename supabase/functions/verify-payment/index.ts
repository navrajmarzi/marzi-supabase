import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers":
        "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
    if (req.method === "OPTIONS") {
        return new Response("ok", { headers: corsHeaders });
    }

    try {
        const body = await req.json() as {
            razorpay_invoice_id?: string;
        };

        const { razorpay_invoice_id } = body;

        if (!razorpay_invoice_id) {
            return new Response(
                JSON.stringify({ error: "Missing invoice ID" }),
                { status: 400, headers: corsHeaders }
            );
        }

        /* ==========================================================
           1️⃣ Razorpay Auth Setup
        ========================================================== */

        const keyId = Deno.env.get("RAZORPAY_KEY_ID");
        const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");

        if (!keyId || !keySecret) {
            throw new Error("Razorpay keys not configured");
        }

        const auth = btoa(`${keyId}:${keySecret}`);

        /* ==========================================================
           2️⃣ FETCH INVOICE FROM RAZORPAY
        ========================================================== */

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
            const errText = await invoiceRes.text();
            throw new Error(`Failed to fetch invoice: ${errText}`);
        }

        const invoiceData = await invoiceRes.json();

        if (invoiceData.status !== "paid") {
            return new Response(
                JSON.stringify({ error: "Invoice not paid yet" }),
                { status: 400, headers: corsHeaders }
            );
        }

        /* ==========================================================
           3️⃣ CONNECT TO SUPABASE
        ========================================================== */

        const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

        const supabase = createClient(
            Deno.env.get("SUPABASE_URL")!,
            serviceRoleKey!
        );

        /* ==========================================================
           4️⃣ FIND REGISTRATION
        ========================================================== */

        const { data: registration, error: fetchError } = await supabase
            .from("events_registrations")
            .select("*")
            .eq("razorpay_invoice_id", razorpay_invoice_id)
            .single();

        if (fetchError || !registration) {
            return new Response(
                JSON.stringify({ error: "Registration not found" }),
                { status: 404, headers: corsHeaders }
            );
        }

        // 🛑 Prevent duplicate processing
        if (registration.payment_status === "paid") {
            return new Response(
                JSON.stringify({
                    success: true,
                    message: "Already processed",
                    invoice_url: invoiceData.short_url || null,
                    registration_id: registration.id,
                }),
                { status: 200, headers: corsHeaders }
            );
        }

        /* ==========================================================
           5️⃣ UPDATE DATABASE
        ========================================================== */

        const { error: updateError } = await supabase
            .from("events_registrations")
            .update({
                razorpay_payment_id: invoiceData.payment_id || null,
                amount_paid: invoiceData.amount_paid,
                payment_status: "paid",
            })
            .eq("razorpay_invoice_id", razorpay_invoice_id);

        if (updateError) {
            throw new Error("Database update failed");
        }

        /* ==========================================================
           6️⃣ RESEND INVOICE LINK (SMS)
        ========================================================== */

        try {
            const notifyRes = await fetch(
                `https://api.razorpay.com/v1/invoices/${razorpay_invoice_id}/notify_by/sms`,
                {
                    method: "POST",
                    headers: {
                        Authorization: `Basic ${auth}`,
                        "Content-Type": "application/json",
                    },
                }
            );

            if (!notifyRes.ok) {
                const errText = await notifyRes.text();
                console.warn("Invoice SMS resend failed:", errText);
            } else {
                console.log("Invoice SMS resent successfully");
            }
        } catch (notifyErr) {
            console.warn("Invoice notify error:", notifyErr);
        }

        /* ==========================================================
           SUCCESS RESPONSE
        ========================================================== */

        return new Response(
            JSON.stringify({
                success: true,
                message: "Invoice verified and marked as paid",
                invoice_url: invoiceData.short_url || null,
                registration_id: registration.id,
            }),
            { status: 200, headers: corsHeaders }
        );

    } catch (err: any) {
        console.error(err);
        return new Response(
            JSON.stringify({ error: err.message }),
            { status: 500, headers: corsHeaders }
        );
    }
});
