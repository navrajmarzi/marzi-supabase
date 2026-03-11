import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-api-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

  try {
    // Lazy imports inside handler to avoid module-level crashes
    const { createClient } = await import("jsr:@supabase/supabase-js@2");
    const nodemailer = (await import("npm:nodemailer@6.9.16")).default;
    const encodingModule = await import("jsr:@std/encoding@1/base64");
    const decodeBase64 = encodingModule.decode ?? encodingModule.decodeBase64;

    const SMTP_USER = Deno.env.get("SMTP_USER") ?? "";
    const SMTP_PASS = Deno.env.get("SMTP_PASS") ?? "";

    const {
      name,
      age,
      gender,
      mobileNumber,
      email,
      coverLetter,
      resume_base64,
      resume_filename,
    } = await req.json();

    if (!name || !name.trim()) {
      return json({ error: "Name is required" }, 400);
    }
    if (!mobileNumber || !mobileNumber.trim()) {
      return json({ error: "Mobile number is required" }, 400);
    }
    if (!email || !email.trim()) {
      return json({ error: "Email is required" }, 400);
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    /* ==========================================================
       UPLOAD RESUME TO SUPABASE STORAGE
    ========================================================== */
    let resumeUrl: string | null = null;

    if (resume_base64 && resume_filename) {
      console.log("Resume received, base64 length:", resume_base64.length, "filename:", resume_filename);
      const fileBytes = decodeBase64(resume_base64);
      const ext = resume_filename.split(".").pop() || "pdf";
      const storagePath = `${Date.now()}_${name.trim().replace(/\s+/g, "_")}.${ext}`;

      const { error: uploadError } = await supabase.storage
        .from("resumes")
        .upload(storagePath, fileBytes, {
          contentType:
            ext === "pdf"
              ? "application/pdf"
              : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          upsert: false,
        });

      if (uploadError) {
        console.error("Resume upload error:", uploadError);
        return json({ error: "Failed to upload resume" }, 500);
      }

      const { data: publicUrlData } = supabase.storage
        .from("resumes")
        .getPublicUrl(storagePath);

      resumeUrl = publicUrlData?.publicUrl ?? null;
    }

    /* ==========================================================
       INSERT INTO CAREERS TABLE
    ========================================================== */
    const { error: insertError } = await supabase.from("careers").insert({
      name: name.trim(),
      age: age ? parseInt(age, 10) : null,
      gender: gender || null,
      mobile_number: mobileNumber.trim(),
      email: email.trim(),
      cover_letter: coverLetter || null,
      resume_url: resumeUrl,
      resume_filename: resume_filename || null,
    });

    if (insertError) {
      console.error("Careers insert error:", insertError);
      return json({ error: "Failed to save application" }, 500);
    }

    /* ==========================================================
       FETCH EMAIL RECIPIENTS & SEND NOTIFICATION
    ========================================================== */
    const { data: configData } = await supabase
      .from("platform_config")
      .select("value")
      .eq("key", "career_application_email_recipients")
      .single();

    const recipients: string[] = configData?.value || [];

    if (recipients.length > 0) {
      const transporter = nodemailer.createTransport({
        host: "smtp.office365.com",
        port: 587,
        secure: false,
        auth: { user: SMTP_USER, pass: SMTP_PASS },
      });

      const subject = `New Career Application - ${name.trim()}`;

      const resumeRow = resumeUrl
        ? `<tr>
            <td style="padding:8px 12px;border:1px solid #e5e7eb;font-weight:bold;">Resume</td>
            <td style="padding:8px 12px;border:1px solid #e5e7eb;"><a href="${resumeUrl}" target="_blank">${resume_filename || "Download"}</a></td>
          </tr>`
        : "";

      const htmlBody = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;">
          <h2 style="color:#374151;">New Career Application</h2>
          <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0;" />
          <table style="border-collapse:collapse;width:100%;">
            <tr>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;font-weight:bold;width:200px;">Name</td>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;">${name.trim()}</td>
            </tr>
            <tr>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;font-weight:bold;">Age</td>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;">${age ?? "-"}</td>
            </tr>
            <tr>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;font-weight:bold;">Gender</td>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;">${gender || "-"}</td>
            </tr>
            <tr>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;font-weight:bold;">Mobile</td>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;">${mobileNumber}</td>
            </tr>
            <tr>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;font-weight:bold;">Email</td>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;">${email}</td>
            </tr>
            <tr>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;font-weight:bold;">Cover Letter</td>
              <td style="padding:8px 12px;border:1px solid #e5e7eb;">${coverLetter || "-"}</td>
            </tr>
            ${resumeRow}
          </table>
          <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0;" />
          <p style="color:#6b7280;font-size:12px;">This is an automated notification from Marzi Careers.</p>
        </div>
      `;

      try {
        await transporter.sendMail({
          from: SMTP_USER,
          to: recipients.join(", "),
          subject,
          html: htmlBody,
        });
        console.log(`Career application email sent for ${name.trim()}`);
      } catch (emailErr: any) {
        console.error("Email send error:", emailErr.message);
      }
    } else {
      console.warn("No career_application_email_recipients configured in platform_config");
    }

    return json({ success: true, message: "Application submitted successfully" });
  } catch (err: any) {
    console.error("join-the-team error:", err.message, err.stack);
    return json({ error: err.message }, 500);
  }
});
