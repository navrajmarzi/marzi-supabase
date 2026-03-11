import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import nodemailer from "npm:nodemailer@6.9.16";

const SMTP_HOST = "smtp.office365.com";
const SMTP_PORT = 587;
const SMTP_USER = Deno.env.get("SMTP_USER") ?? "";
const SMTP_PASS = Deno.env.get("SMTP_PASS") ?? "";
const RECIPIENT = "holidays@marzi.life";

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
    const { name, phone, travel_name, travel_slug } = body;

    if (!name || !phone) {
      return json({ error: "Missing required fields: name, phone" }, 400);
    }

    const customerName = String(name).trim();
    const customerPhone = String(phone).trim();
    const travelLabel = travel_name || travel_slug || "Unknown Trip";

    const subject = `New Travel Inquiry - ${customerName} - ${travelLabel}`;

    const htmlBody = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #374151; margin-bottom: 8px;">New Travel Inquiry</h2>
        <p style="color: #6b7280;">A new inquiry has been received for <strong>${travelLabel}</strong>.</p>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
        <h3 style="color: #374151; margin-bottom: 12px;">Customer Details</h3>
        <table style="border-collapse: collapse; width: 100%;">
          <tr>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; font-weight: bold; width: 200px;">Name</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb;">${customerName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; font-weight: bold;">Phone Number</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb;">${customerPhone}</td>
          </tr>
          <tr>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb; font-weight: bold;">Trip</td>
            <td style="padding: 8px 12px; border: 1px solid #e5e7eb;">${travelLabel}</td>
          </tr>
        </table>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
        <p style="color: #6b7280; font-size: 12px;">Please reach out to the customer at the earliest.</p>
      </div>
    `;

    const info = await transporter.sendMail({
      from: SMTP_USER,
      to: RECIPIENT,
      subject,
      html: htmlBody,
    });

    console.log(`Travel inquiry email sent for ${customerName} - ${travelLabel}. MessageId: ${info.messageId}`);

    return json({ success: true, message: "Email sent" });
  } catch (err: any) {
    console.error("send-travel-inquiry-email error:", err);
    return json({ error: err.message }, 500);
  }
});
