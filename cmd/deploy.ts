import { $ } from "bun";
import { resolve, join } from "path";

const ROOT = resolve(import.meta.dir, "..");
const FUNCTIONS_DIR = join(ROOT, "supabase", "functions");

const PROJECT_ID = "rjoldgoscjiwzrazrbfg";

const NO_JWT_FUNCTIONS = new Set([
  "leads",
  "md-submit",
  "razorpay-webhook",
  "send-registration-email",
  "send-travel-inquiry-email",
  "travel-register",
  "verify-payment-v2",
]);

// ── Helpers ──────────────────────────────────────────────

// Bun auto-loads .env from cwd (cmd/), no manual parsing needed

function getAllFunctions(): string[] {
  return Array.from(new Bun.Glob("*/index.ts").scanSync(FUNCTIONS_DIR))
    .map((f) => f.split("/")[0])
    .filter((d): d is string => d !== undefined && !d.startsWith("_"))
    .sort();
}

async function deploy(name: string): Promise<boolean> {
  const entryFile = Bun.file(join(FUNCTIONS_DIR, name, "index.ts"));
  if (!(await entryFile.exists())) {
    console.error(`  ✗ Not found: ${name}`);
    return false;
  }

  if (!Bun.env.SUPABASE_ACCESS_TOKEN) {
    console.error("  ✗ SUPABASE_ACCESS_TOKEN not set. Add it to cmd/.env");
    process.exit(1);
  }

  const noJwt = NO_JWT_FUNCTIONS.has(name);
  console.log(`  → ${name}${noJwt ? " (no-jwt)" : ""}`);

  const cmd = ["bunx", "supabase", "functions", "deploy", name, "--project-ref", PROJECT_ID];
  if (noJwt) cmd.push("--no-verify-jwt");

  const result = await $`${cmd}`.env({ ...process.env }).cwd(ROOT).nothrow();

  if (result.exitCode === 0) {
    console.log(`  ✓ ${name}`);
    return true;
  } else {
    console.error(`  ✗ ${name}`);
    console.error(result.stderr.toString());
    return false;
  }
}

// ── Interactive menu ─────────────────────────────────────

async function prompt(msg: string): Promise<string> {
  process.stdout.write(msg);
  for await (const line of console) {
    return line.trim();
  }
  return "";
}

async function interactive() {
  const fns = getAllFunctions();

  console.log("\n=== Marzi Edge Function Deployer ===\n");
  console.log("  1) Deploy ALL functions");
  console.log("  2) Deploy specific function(s)");
  console.log("  0) Exit\n");

  const choice = await prompt("Select: ");

  if (choice === "0") return;

  if (choice === "1") {
    await deployMany(fns);
    return;
  }

  if (choice === "2") {
    console.log("\nAvailable functions:\n");
    fns.forEach((fn, i) => {
      const tag = NO_JWT_FUNCTIONS.has(fn) ? " [no-jwt]" : "";
      console.log(`  ${String(i + 1).padStart(2)}) ${fn}${tag}`);
    });
    console.log("\nEnter numbers (e.g. 1 3 5) or 'all':");
    const sel = await prompt("> ");

    if (sel.toLowerCase() === "all") {
      await deployMany(fns);
      return;
    }

    const selected = sel
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => n >= 1 && n <= fns.length)
      .map((n) => fns[n - 1]);

    if (!selected.length) {
      console.log("No valid selection.");
      return;
    }
    await deployMany(selected);
    return;
  }

  console.log("Invalid option.");
}

async function deployMany(names: string[]) {
  console.log(`\nDeploying ${names.length} function(s)...\n`);
  let failed = 0;
  for (const name of names) {
    if (!(await deploy(name))) failed++;
  }
  console.log("\n" + "=".repeat(40));
  console.log(`  Succeeded: ${names.length - failed}`);
  if (failed) {
    console.log(`  Failed:    ${failed}`);
    process.exit(1);
  } else {
    console.log("  All deployed!");
  }
}

// ── Main ─────────────────────────────────────────────────

const args = process.argv.slice(2);

if (args.length === 0) {
  await interactive();
} else if (args[0] === "--all") {
  await deployMany(getAllFunctions());
} else if (args[0] === "--list") {
  const fns = getAllFunctions();
  console.log(`\n${fns.length} functions:\n`);
  fns.forEach((fn) => {
    const tag = NO_JWT_FUNCTIONS.has(fn) ? " [no-jwt]" : "";
    console.log(`  ${fn}${tag}`);
  });
} else {
  await deployMany(args);
}
