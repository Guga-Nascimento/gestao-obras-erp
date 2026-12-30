CREATE TYPE "public"."status_aditivo" AS ENUM('RASCUNHO', 'APROVADO');--> statement-breakpoint
CREATE TYPE "public"."status_contrato" AS ENUM('RASCUNHO', 'ATIVO', 'ENCERRADO', 'CANCELADO');--> statement-breakpoint
CREATE TYPE "public"."status_medicao" AS ENUM('RASCUNHO', 'APROVADA', 'ESTORNADA');--> statement-breakpoint
CREATE TABLE "aditivo" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"contrato_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"motivo" text NOT NULL,
	"status" "status_aditivo" DEFAULT 'RASCUNHO' NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"aprovado_por" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"aprovado_em" timestamp with time zone,
	CONSTRAINT "aditivo_vinculo_unico" UNIQUE("empresa_id","contrato_id","id"),
	CONSTRAINT "aditivo_numero_unico" UNIQUE("contrato_id","numero")
);--> statement-breakpoint
CREATE TABLE "aditivo_alteracao" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"contrato_id" uuid NOT NULL,
	"aditivo_id" uuid NOT NULL,
	"contrato_item_id" uuid NOT NULL,
	"delta_quantidade" numeric(14, 4) NOT NULL,
	CONSTRAINT "aditivo_alteracao_sem_repeticao" UNIQUE("aditivo_id","contrato_item_id")
);--> statement-breakpoint
CREATE TABLE "contrato" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"obra_id" uuid NOT NULL,
	"cliente_id" uuid NOT NULL,
	"numero" text NOT NULL,
	"objeto" text NOT NULL,
	"data_assinatura" date,
	"data_inicio" date,
	"data_termino" date,
	"status" "status_contrato" DEFAULT 'RASCUNHO' NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"aprovado_por" text,
	"cancelado_por" text,
	"encerrado_por" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"aprovado_em" timestamp with time zone,
	"cancelado_em" timestamp with time zone,
	"encerrado_em" timestamp with time zone,
	"motivo_cancelamento" text,
	CONSTRAINT "contrato_empresa_id_id_unico" UNIQUE("empresa_id","id"),
	CONSTRAINT "contrato_vinculo_medicao_unico" UNIQUE("empresa_id","id","obra_id","cliente_id"),
	CONSTRAINT "contrato_numero_unico" UNIQUE("empresa_id","numero")
);--> statement-breakpoint
CREATE TABLE "contrato_evento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"contrato_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"descricao" text NOT NULL,
	"usuario_id" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "contrato_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"contrato_id" uuid NOT NULL,
	"aditivo_id" uuid,
	"ordem" integer NOT NULL,
	"descricao" text NOT NULL,
	"unidade" text NOT NULL,
	"quantidade" numeric(14, 4) NOT NULL,
	"preco_unitario_centavos" bigint NOT NULL,
	CONSTRAINT "contrato_item_vinculo_unico" UNIQUE("empresa_id","contrato_id","id")
);--> statement-breakpoint
CREATE TABLE "medicao" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"contrato_id" uuid NOT NULL,
	"obra_id" uuid NOT NULL,
	"cliente_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"periodo_inicio" date NOT NULL,
	"periodo_fim" date NOT NULL,
	"observacoes" text,
	"status" "status_medicao" DEFAULT 'RASCUNHO' NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"valor_centavos" bigint,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"aprovado_por" text,
	"estornado_por" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"aprovado_em" timestamp with time zone,
	"estornado_em" timestamp with time zone,
	"motivo_estorno" text,
	CONSTRAINT "medicao_vinculo_unico" UNIQUE("empresa_id","contrato_id","id"),
	CONSTRAINT "medicao_vinculo_financeiro_unico" UNIQUE("empresa_id","id","obra_id","cliente_id"),
	CONSTRAINT "medicao_numero_unico" UNIQUE("contrato_id","numero")
);--> statement-breakpoint
CREATE TABLE "medicao_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"contrato_id" uuid NOT NULL,
	"medicao_id" uuid NOT NULL,
	"contrato_item_id" uuid NOT NULL,
	"quantidade" numeric(14, 4) NOT NULL,
	"valor_centavos" bigint,
	CONSTRAINT "medicao_item_sem_repeticao" UNIQUE("medicao_id","contrato_item_id")
);--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD COLUMN "medicao_id" uuid;--> statement-breakpoint
ALTER TABLE "aditivo" ADD CONSTRAINT "aditivo_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aditivo" ADD CONSTRAINT "aditivo_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aditivo" ADD CONSTRAINT "aditivo_aprovado_por_auth_user_id_fk" FOREIGN KEY ("aprovado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aditivo" ADD CONSTRAINT "aditivo_contrato_fk" FOREIGN KEY ("empresa_id","contrato_id") REFERENCES "public"."contrato"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aditivo_alteracao" ADD CONSTRAINT "aditivo_alteracao_aditivo_fk" FOREIGN KEY ("empresa_id","contrato_id","aditivo_id") REFERENCES "public"."aditivo"("empresa_id","contrato_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aditivo_alteracao" ADD CONSTRAINT "aditivo_alteracao_item_fk" FOREIGN KEY ("empresa_id","contrato_id","contrato_item_id") REFERENCES "public"."contrato_item"("empresa_id","contrato_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato" ADD CONSTRAINT "contrato_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato" ADD CONSTRAINT "contrato_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato" ADD CONSTRAINT "contrato_aprovado_por_auth_user_id_fk" FOREIGN KEY ("aprovado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato" ADD CONSTRAINT "contrato_cancelado_por_auth_user_id_fk" FOREIGN KEY ("cancelado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato" ADD CONSTRAINT "contrato_encerrado_por_auth_user_id_fk" FOREIGN KEY ("encerrado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato" ADD CONSTRAINT "contrato_obra_fk" FOREIGN KEY ("empresa_id","obra_id") REFERENCES "public"."obra"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato" ADD CONSTRAINT "contrato_cliente_fk" FOREIGN KEY ("empresa_id","cliente_id") REFERENCES "public"."parceiro"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato_evento" ADD CONSTRAINT "contrato_evento_usuario_id_auth_user_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato_evento" ADD CONSTRAINT "contrato_evento_contrato_fk" FOREIGN KEY ("empresa_id","contrato_id") REFERENCES "public"."contrato"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato_item" ADD CONSTRAINT "contrato_item_contrato_fk" FOREIGN KEY ("empresa_id","contrato_id") REFERENCES "public"."contrato"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato_item" ADD CONSTRAINT "contrato_item_aditivo_fk" FOREIGN KEY ("empresa_id","contrato_id","aditivo_id") REFERENCES "public"."aditivo"("empresa_id","contrato_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medicao" ADD CONSTRAINT "medicao_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medicao" ADD CONSTRAINT "medicao_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medicao" ADD CONSTRAINT "medicao_aprovado_por_auth_user_id_fk" FOREIGN KEY ("aprovado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medicao" ADD CONSTRAINT "medicao_estornado_por_auth_user_id_fk" FOREIGN KEY ("estornado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medicao" ADD CONSTRAINT "medicao_contrato_fk" FOREIGN KEY ("empresa_id","contrato_id","obra_id","cliente_id") REFERENCES "public"."contrato"("empresa_id","id","obra_id","cliente_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medicao_item" ADD CONSTRAINT "medicao_item_medicao_fk" FOREIGN KEY ("empresa_id","contrato_id","medicao_id") REFERENCES "public"."medicao"("empresa_id","contrato_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medicao_item" ADD CONSTRAINT "medicao_item_contrato_item_fk" FOREIGN KEY ("empresa_id","contrato_id","contrato_item_id") REFERENCES "public"."contrato_item"("empresa_id","contrato_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "aditivo_um_rascunho_por_contrato" ON "aditivo" USING btree ("contrato_id") WHERE "aditivo"."status" = 'RASCUNHO';--> statement-breakpoint
CREATE UNIQUE INDEX "contrato_um_aberto_por_obra" ON "contrato" USING btree ("obra_id") WHERE "contrato"."status" in ('RASCUNHO', 'ATIVO');
