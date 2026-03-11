import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

const SMTP_HOST = "smtp.office365.com";
const SMTP_PORT = 587;
const SMTP_USER = Deno.env.get("SMTP_USER") ?? "";
const SMTP_PASS = Deno.env.get("SMTP_PASS") ?? "";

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

const transporter = nodemailer.createTransport({
  host: SMTP_HOST,
  port: SMTP_PORT,
  secure: false,
  auth: {
    user: SMTP_USER,
    pass: SMTP_PASS,
  },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const {
      name,
      mobile_number,
      age,
      event_id,
      event_name,
      amount_paid,
      tickets_count,
    } = body;

    if (!name || !event_id) {
      return json({ error: "Missing required fields: name, event_id" }, 400);
    }

    /* ==========================================================
       FETCH RECIPIENTS FROM platform_config
    ========================================================== */
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    const { data: configData } = await supabase
      .from("platform_config")
      .select("value")
      .eq("key", "event_registration_email_recipients")
      .single();

    const recipients: string[] = configData?.value || [];

    if (recipients.length === 0) {
      console.warn("No email recipients configured in platform_config");
      return json({ success: false, message: "No recipients configured" });
    }

    /* ==========================================================
       BUILD EMAIL
    ========================================================== */
    const customerName = String(name).trim();
    const eventLabel = event_name || `Event ${event_id}`;
    const subject = `Event Registration Confirmation - ${customerName} - ${eventLabel}`;

    const htmlBody = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <p>This is an automated notification to confirm event registration for <strong>${eventLabel}</strong> - <strong>${event_id}</strong></p>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
        <h3 style="color: #374151; margin-bottom: 12px;">Customer Details</h3>
        <table style="border-collapse: collapse; width: 100%;">
          <tr>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; font-weight: bold; width: 200px;">Name</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb;">${customerName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; font-weight: bold;">Age</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb;">${age ?? "-"}</td>
          </tr>
          <tr>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; font-weight: bold;">Phone Number</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb;">${mobile_number || "-"}</td>
          </tr>
          <tr>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; font-weight: bold;">Tickets</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb;">${tickets_count || 1}</td>
          </tr>
          <tr>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; font-weight: bold;">Amount Paid after Discount</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb;">Rs ${amount_paid ?? 0}</td>
          </tr>
        </table>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
        <p style="color: #6b7280; font-size: 12px;">Thank You!</p>
      </div>
    `;

    /* ==========================================================
       SEND EMAIL VIA NODEMAILER (Microsoft 365)
    ========================================================== */
    const info = await transporter.sendMail({
      from: SMTP_USER,
      to: recipients.join(", "),
      subject,
      html: htmlBody,
    });

    console.log(`Registration email sent to ${recipients.length} recipients for ${customerName} - ${eventLabel}. MessageId: ${info.messageId}`);

    return json({ success: true, message: "Email sent", recipients_count: recipients.length });
  } catch (err: any) {
    console.error("send-registration-email error:", err);
    return json({ error: err.message }, 500);
  }
});
