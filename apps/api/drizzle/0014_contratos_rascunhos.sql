ALTER TYPE "public"."status_aditivo" ADD VALUE 'CANCELADO';--> statement-breakpoint
ALTER TYPE "public"."status_medicao" ADD VALUE 'CANCELADA';--> statement-breakpoint
ALTER TABLE "aditivo" ADD COLUMN "delta_valor_centavos" bigint;--> statement-breakpoint
ALTER TABLE "aditivo" ADD COLUMN "cancelado_por" text;--> statement-breakpoint
ALTER TABLE "aditivo" ADD COLUMN "cancelado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "aditivo" ADD COLUMN "motivo_cancelamento" text;--> statement-breakpoint
ALTER TABLE "medicao" ADD COLUMN "cancelado_por" text;--> statement-breakpoint
ALTER TABLE "medicao" ADD COLUMN "cancelado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "medicao" ADD COLUMN "motivo_cancelamento" text;--> statement-breakpoint
ALTER TABLE "aditivo" ADD CONSTRAINT "aditivo_cancelado_por_auth_user_id_fk" FOREIGN KEY ("cancelado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medicao" ADD CONSTRAINT "medicao_cancelado_por_auth_user_id_fk" FOREIGN KEY ("cancelado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;