ALTER TABLE "payment" ADD COLUMN IF NOT EXISTS "turn_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "payout" ADD COLUMN IF NOT EXISTS "rejection_reason" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_id_number_turn_status_idx" ON "payment" USING btree ("id_number","turn_number","status");
