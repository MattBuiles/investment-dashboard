import type { SupabaseClient } from "@supabase/supabase-js";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { Resend } from "resend";
import type { Database } from "@/types/database";
import { getFeedbackFromAddress, getResendApiKey } from "@/lib/env";
import { cdtValueAt } from "@/lib/history";
import { findOwner } from "@/lib/notion-patrimonio";
import type { Account } from "@/lib/portfolio";
import { formatCurrency } from "@/lib/utils";

const REMINDER_DAYS = [30, 7, 1];

/** Emails due on `today` (YYYY-MM-DD): one per CDT maturing in 30, 7 or 1 days. */
export function dueReminders(accounts: Account[], today: string) {
  return accounts.flatMap((a) => {
    if (a.kind !== "cdt" || !a.maturity_date) return [];
    const maturity = parseISO(a.maturity_date);
    const days = differenceInCalendarDays(maturity, parseISO(today));
    if (!REMINDER_DAYS.includes(days)) return [];

    const when = days === 1 ? "mañana" : `en ${days} días`;
    return [
      {
        // The cron runs twice a day: Resend drops a repeated key for 24 hours.
        key: `cdt-${a.id}-${a.maturity_date}-${days}`,
        subject: `Tu CDT ${a.name} vence ${when}`,
        text: [
          `${a.name}${a.institution ? ` (${a.institution})` : ""} vence ${when}, el ${a.maturity_date}.`,
          "",
          `Capital: ${formatCurrency(Number(a.principal ?? 0), a.currency)}`,
          `Pago estimado, neto de retención: ${formatCurrency(cdtValueAt(a, maturity), a.currency)}`,
          "",
          "Revisa si tiene renovación automática y decide a dónde va la plata.",
        ].join("\n"),
      },
    ];
  });
}

/** Emails the owner about CDTs close to maturity. Owner only, like the Notion sync. */
export async function sendCdtReminders(admin: SupabaseClient<Database>): Promise<string> {
  if (!process.env.OWNER_EMAIL || !process.env.RESEND_API_KEY) return "off";

  const owner = await findOwner(admin);
  if (!owner?.email) return "owner-not-found";

  const { data, error } = await admin
    .from("accounts")
    .select("*")
    .eq("user_id", owner.id)
    .eq("kind", "cdt");
  if (error) throw error;

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  const due = dueReminders(data, today);
  const resend = new Resend(getResendApiKey());
  const errors: string[] = [];
  for (const { key, subject, text } of due) {
    const res = await resend.emails.send(
      { from: getFeedbackFromAddress(), to: [owner.email], subject, text },
      { idempotencyKey: key }
    );
    if (res.error) errors.push(res.error.message);
  }
  if (errors.length) throw new Error(`Resend: ${errors.join("; ")}`);
  return `sent ${due.length}`;
}
