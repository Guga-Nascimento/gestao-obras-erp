CREATE TYPE "public"."status_venda" AS ENUM('RASCUNHO', 'CONFIRMADA', 'CANCELADA');--> statement-breakpoint
CREATE TYPE "public"."tipo_parcela_venda" AS ENUM('ENTRADA', 'PARCELA');--> statement-breakpoint
CREATE TYPE "public"."tipo_unidade" AS ENUM('APARTAMENTO', 'CASA', 'LOTE', 'SALA_COMERCIAL', 'LOJA', 'GARAGEM', 'OUTRO');--> statement-breakpoint
CREATE TABLE "reserva" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"obra_id" uuid NOT NULL,
	"unidade_id" uuid NOT NULL,
	"cliente_id" uuid NOT NULL,
	"valida_ate" timestamp with time zone NOT NULL,
	"observacoes" text,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"cancelado_por" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelado_em" timestamp with time zone,
	"motivo_cancelamento" text,
	"venda_id" uuid,
	"convertida_em" timestamp with time zone,
	CONSTRAINT "reserva_vinculo_unico" UNIQUE("empresa_id","id")
);--> statement-breakpoint
CREATE TABLE "unidade" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"obra_id" uuid NOT NULL,
	"identificacao" text NOT NULL,
	"tipo" "tipo_unidade" NOT NULL,
	"bloco" text,
	"area_m2" numeric(12, 2),
	"preco_tabela_centavos" bigint NOT NULL,
	"ativo" boolean DEFAULT true NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unidade_vinculo_unico" UNIQUE("empresa_id","obra_id","id")
);--> statement-breakpoint
CREATE TABLE "unidade_evento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"obra_id" uuid NOT NULL,
	"unidade_id" uuid NOT NULL,
	"reserva_id" uuid,
	"venda_id" uuid,
	"tipo" text NOT NULL,
	"descricao" text NOT NULL,
	"usuario_id" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "venda" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"obra_id" uuid NOT NULL,
	"unidade_id" uuid NOT NULL,
	"cliente_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"status" "status_venda" DEFAULT 'RASCUNHO' NOT NULL,
	"preco_tabela_centavos" bigint,
	"valor_negociado_centavos" bigint NOT NULL,
	"observacoes" text,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"confirmado_por" text,
	"cancelado_por" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmado_em" timestamp with time zone,
	"cancelado_em" timestamp with time zone,
	"motivo_cancelamento" text,
	CONSTRAINT "venda_vinculo_unico" UNIQUE("empresa_id","id"),
	CONSTRAINT "venda_vinculo_financeiro_unico" UNIQUE("empresa_id","id","obra_id","cliente_id"),
	CONSTRAINT "venda_vinculo_unidade_unico" UNIQUE("empresa_id","unidade_id","id"),
	CONSTRAINT "venda_numero_unico" UNIQUE("empresa_id","numero")
);--> statement-breakpoint
CREATE TABLE "venda_parcela" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"venda_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"tipo" "tipo_parcela_venda" NOT NULL,
	"vencimento" date NOT NULL,
	"valor_centavos" bigint NOT NULL,
	CONSTRAINT "venda_parcela_numero_unico" UNIQUE("venda_id","numero")
);--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD COLUMN "venda_id" uuid;--> statement-breakpoint
ALTER TABLE "reserva" ADD CONSTRAINT "reserva_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reserva" ADD CONSTRAINT "reserva_cancelado_por_auth_user_id_fk" FOREIGN KEY ("cancelado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reserva" ADD CONSTRAINT "reserva_unidade_fk" FOREIGN KEY ("empresa_id","obra_id","unidade_id") REFERENCES "public"."unidade"("empresa_id","obra_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reserva" ADD CONSTRAINT "reserva_cliente_fk" FOREIGN KEY ("empresa_id","cliente_id") REFERENCES "public"."parceiro"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reserva" ADD CONSTRAINT "reserva_venda_fk" FOREIGN KEY ("empresa_id","unidade_id","venda_id") REFERENCES "public"."venda"("empresa_id","unidade_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unidade" ADD CONSTRAINT "unidade_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unidade" ADD CONSTRAINT "unidade_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unidade" ADD CONSTRAINT "unidade_obra_fk" FOREIGN KEY ("empresa_id","obra_id") REFERENCES "public"."obra"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unidade_evento" ADD CONSTRAINT "unidade_evento_usuario_id_auth_user_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unidade_evento" ADD CONSTRAINT "unidade_evento_unidade_fk" FOREIGN KEY ("empresa_id","obra_id","unidade_id") REFERENCES "public"."unidade"("empresa_id","obra_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unidade_evento" ADD CONSTRAINT "unidade_evento_reserva_fk" FOREIGN KEY ("empresa_id","reserva_id") REFERENCES "public"."reserva"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unidade_evento" ADD CONSTRAINT "unidade_evento_venda_fk" FOREIGN KEY ("empresa_id","venda_id") REFERENCES "public"."venda"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venda" ADD CONSTRAINT "venda_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venda" ADD CONSTRAINT "venda_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venda" ADD CONSTRAINT "venda_confirmado_por_auth_user_id_fk" FOREIGN KEY ("confirmado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venda" ADD CONSTRAINT "venda_cancelado_por_auth_user_id_fk" FOREIGN KEY ("cancelado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venda" ADD CONSTRAINT "venda_unidade_fk" FOREIGN KEY ("empresa_id","obra_id","unidade_id") REFERENCES "public"."unidade"("empresa_id","obra_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venda" ADD CONSTRAINT "venda_cliente_fk" FOREIGN KEY ("empresa_id","cliente_id") REFERENCES "public"."parceiro"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venda_parcela" ADD CONSTRAINT "venda_parcela_venda_fk" FOREIGN KEY ("empresa_id","venda_id") REFERENCES "public"."venda"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "unidade_identificacao_unica" ON "unidade" USING btree ("obra_id",lower("identificacao"));--> statement-breakpoint
CREATE UNIQUE INDEX "venda_uma_confirmada_por_unidade" ON "venda" USING btree ("unidade_id") WHERE "venda"."status" = 'CONFIRMADA';
