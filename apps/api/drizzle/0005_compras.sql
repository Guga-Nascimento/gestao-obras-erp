CREATE TYPE "public"."status_cotacao" AS ENUM('ABERTA', 'SELECIONADA', 'NAO_SELECIONADA');--> statement-breakpoint
CREATE TYPE "public"."status_solicitacao" AS ENUM('ABERTA', 'COTACAO_SELECIONADA', 'CANCELADA');--> statement-breakpoint
CREATE TABLE "cotacao" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"solicitacao_id" uuid NOT NULL,
	"fornecedor_id" uuid NOT NULL,
	"status" "status_cotacao" DEFAULT 'ABERTA' NOT NULL,
	"prazo_entrega_dias" integer,
	"condicoes_pagamento" text,
	"frete_centavos" bigint DEFAULT 0 NOT NULL,
	"desconto_centavos" bigint DEFAULT 0 NOT NULL,
	"observacoes" text,
	"versao" integer DEFAULT 1 NOT NULL,
	"justificativa_selecao" text,
	"total_materiais_selecionado_centavos" bigint,
	"total_final_selecionado_centavos" bigint,
	"selecionado_por" text,
	"selecionado_em" timestamp with time zone,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cotacao_vinculo_unico" UNIQUE("empresa_id","solicitacao_id","id"),
	CONSTRAINT "cotacao_uma_por_fornecedor" UNIQUE("solicitacao_id","fornecedor_id")
);
--> statement-breakpoint
CREATE TABLE "cotacao_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"solicitacao_id" uuid NOT NULL,
	"cotacao_id" uuid NOT NULL,
	"solicitacao_item_id" uuid NOT NULL,
	"quantidade" numeric(14, 4) NOT NULL,
	"preco_unitario_centavos" bigint NOT NULL,
	"total_centavos" bigint NOT NULL,
	CONSTRAINT "cotacao_item_sem_repeticao" UNIQUE("cotacao_id","solicitacao_item_id")
);
--> statement-breakpoint
CREATE TABLE "parceiro" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"contato_nome" text,
	"telefone" text,
	"email" text,
	"observacoes" text,
	"eh_fornecedor" boolean DEFAULT true NOT NULL,
	"ativo" boolean DEFAULT true NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "parceiro_empresa_id_id_unico" UNIQUE("empresa_id","id")
);
--> statement-breakpoint
CREATE TABLE "solicitacao_compra" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"obra_id" uuid NOT NULL,
	"orcamento_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"titulo" text NOT NULL,
	"data_necessidade" date,
	"observacoes" text,
	"status" "status_solicitacao" DEFAULT 'ABERTA' NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"cancelado_por" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelado_em" timestamp with time zone,
	"motivo_cancelamento" text,
	CONSTRAINT "solicitacao_empresa_id_id_unico" UNIQUE("empresa_id","id"),
	CONSTRAINT "solicitacao_vinculo_orcamento_unico" UNIQUE("empresa_id","id","orcamento_id"),
	CONSTRAINT "solicitacao_numero_unico" UNIQUE("empresa_id","numero")
);
--> statement-breakpoint
CREATE TABLE "solicitacao_evento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"solicitacao_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"descricao" text NOT NULL,
	"usuario_id" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "solicitacao_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"solicitacao_id" uuid NOT NULL,
	"orcamento_id" uuid NOT NULL,
	"orcamento_item_id" uuid NOT NULL,
	"ordem" integer NOT NULL,
	"etapa_nome" text NOT NULL,
	"descricao" text NOT NULL,
	"unidade" text NOT NULL,
	"quantidade" numeric(14, 4) NOT NULL,
	"preco_referencia_centavos" bigint NOT NULL,
	CONSTRAINT "solicitacao_item_vinculo_unico" UNIQUE("empresa_id","solicitacao_id","id"),
	CONSTRAINT "solicitacao_item_sem_repeticao" UNIQUE("solicitacao_id","orcamento_item_id")
);
--> statement-breakpoint
ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_vinculo_obra_unico" UNIQUE("empresa_id","obra_id","id");--> statement-breakpoint
ALTER TABLE "orcamento_item" ADD CONSTRAINT "orcamento_item_vinculo_unico" UNIQUE("empresa_id","orcamento_id","id");--> statement-breakpointALTER TABLE "cotacao" ADD CONSTRAINT "cotacao_selecionado_por_auth_user_id_fk" FOREIGN KEY ("selecionado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cotacao" ADD CONSTRAINT "cotacao_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cotacao" ADD CONSTRAINT "cotacao_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cotacao" ADD CONSTRAINT "cotacao_solicitacao_fk" FOREIGN KEY ("empresa_id","solicitacao_id") REFERENCES "public"."solicitacao_compra"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cotacao" ADD CONSTRAINT "cotacao_fornecedor_fk" FOREIGN KEY ("empresa_id","fornecedor_id") REFERENCES "public"."parceiro"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cotacao_item" ADD CONSTRAINT "cotacao_item_cotacao_fk" FOREIGN KEY ("empresa_id","solicitacao_id","cotacao_id") REFERENCES "public"."cotacao"("empresa_id","solicitacao_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cotacao_item" ADD CONSTRAINT "cotacao_item_solicitacao_item_fk" FOREIGN KEY ("empresa_id","solicitacao_id","solicitacao_item_id") REFERENCES "public"."solicitacao_item"("empresa_id","solicitacao_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parceiro" ADD CONSTRAINT "parceiro_empresa_id_empresa_id_fk" FOREIGN KEY ("empresa_id") REFERENCES "public"."empresa"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parceiro" ADD CONSTRAINT "parceiro_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parceiro" ADD CONSTRAINT "parceiro_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solicitacao_compra" ADD CONSTRAINT "solicitacao_compra_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solicitacao_compra" ADD CONSTRAINT "solicitacao_compra_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solicitacao_compra" ADD CONSTRAINT "solicitacao_compra_cancelado_por_auth_user_id_fk" FOREIGN KEY ("cancelado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solicitacao_compra" ADD CONSTRAINT "solicitacao_orcamento_fk" FOREIGN KEY ("empresa_id","obra_id","orcamento_id") REFERENCES "public"."orcamento"("empresa_id","obra_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solicitacao_evento" ADD CONSTRAINT "solicitacao_evento_usuario_id_auth_user_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solicitacao_evento" ADD CONSTRAINT "solicitacao_evento_solicitacao_fk" FOREIGN KEY ("empresa_id","solicitacao_id") REFERENCES "public"."solicitacao_compra"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solicitacao_item" ADD CONSTRAINT "solicitacao_item_solicitacao_fk" FOREIGN KEY ("empresa_id","solicitacao_id","orcamento_id") REFERENCES "public"."solicitacao_compra"("empresa_id","id","orcamento_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solicitacao_item" ADD CONSTRAINT "solicitacao_item_orcamento_item_fk" FOREIGN KEY ("empresa_id","orcamento_id","orcamento_item_id") REFERENCES "public"."orcamento_item"("empresa_id","orcamento_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cotacao_uma_selecionada_por_solicitacao" ON "cotacao" USING btree ("solicitacao_id") WHERE "cotacao"."status" = 'SELECIONADA';
