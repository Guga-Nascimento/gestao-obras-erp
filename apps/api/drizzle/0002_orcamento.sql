CREATE TYPE "public"."status_orcamento" AS ENUM('RASCUNHO', 'APROVADO', 'SUBSTITUIDO');--> statement-breakpoint
CREATE TABLE "orcamento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"obra_id" uuid NOT NULL,
	"revisao" integer NOT NULL,
	"status" "status_orcamento" DEFAULT 'RASCUNHO' NOT NULL,
	"baseado_em_id" uuid,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"aprovado_por" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"aprovado_em" timestamp with time zone,
	"substituido_em" timestamp with time zone,
	CONSTRAINT "orcamento_empresa_id_id_unico" UNIQUE("empresa_id","id"),
	CONSTRAINT "orcamento_obra_revisao_unico" UNIQUE("obra_id","revisao")
);
--> statement-breakpoint
CREATE TABLE "orcamento_etapa" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"orcamento_id" uuid NOT NULL,
	"ordem" integer NOT NULL,
	"nome" text NOT NULL,
	CONSTRAINT "orcamento_etapa_vinculo_unico" UNIQUE("empresa_id","orcamento_id","id"),
	CONSTRAINT "orcamento_etapa_ordem_unica" UNIQUE("orcamento_id","ordem")
);
--> statement-breakpoint
CREATE TABLE "orcamento_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"orcamento_id" uuid NOT NULL,
	"etapa_id" uuid NOT NULL,
	"ordem" integer NOT NULL,
	"descricao" text NOT NULL,
	"unidade" text NOT NULL,
	"quantidade" numeric(14, 4) NOT NULL,
	"preco_unitario_centavos" bigint NOT NULL,
	"total_centavos" bigint NOT NULL,
	CONSTRAINT "orcamento_item_ordem_unica" UNIQUE("etapa_id","ordem")
);
--> statement-breakpoint
ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_aprovado_por_auth_user_id_fk" FOREIGN KEY ("aprovado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_obra_fk" FOREIGN KEY ("empresa_id","obra_id") REFERENCES "public"."obra"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_baseado_em_fk" FOREIGN KEY ("empresa_id","baseado_em_id") REFERENCES "public"."orcamento"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orcamento_etapa" ADD CONSTRAINT "orcamento_etapa_orcamento_fk" FOREIGN KEY ("empresa_id","orcamento_id") REFERENCES "public"."orcamento"("empresa_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orcamento_item" ADD CONSTRAINT "orcamento_item_etapa_fk" FOREIGN KEY ("empresa_id","orcamento_id","etapa_id") REFERENCES "public"."orcamento_etapa"("empresa_id","orcamento_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "orcamento_uma_vigente_por_obra" ON "orcamento" USING btree ("obra_id") WHERE "orcamento"."status" = 'APROVADO';--> statement-breakpoint
CREATE UNIQUE INDEX "orcamento_um_rascunho_por_obra" ON "orcamento" USING btree ("obra_id") WHERE "orcamento"."status" = 'RASCUNHO';