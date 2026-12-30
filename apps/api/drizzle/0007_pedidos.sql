CREATE TABLE "pedido_compra" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"obra_id" uuid NOT NULL,
	"solicitacao_id" uuid NOT NULL,
	"orcamento_id" uuid NOT NULL,
	"cotacao_id" uuid NOT NULL,
	"fornecedor_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"prazo_entrega_dias" integer,
	"condicoes_pagamento" text,
	"observacoes_cotacao" text,
	"frete_centavos" bigint NOT NULL,
	"desconto_centavos" bigint NOT NULL,
	"total_materiais_centavos" bigint NOT NULL,
	"total_final_centavos" bigint NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"emitido_por" text NOT NULL,
	"emitido_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelado_por" text,
	"cancelado_em" timestamp with time zone,
	"motivo_cancelamento" text,
	CONSTRAINT "pedido_empresa_id_id_unico" UNIQUE("empresa_id","id"),
	CONSTRAINT "pedido_vinculo_solicitacao_unico" UNIQUE("empresa_id","id","solicitacao_id"),
	CONSTRAINT "pedido_numero_unico" UNIQUE("empresa_id","numero"),
	CONSTRAINT "pedido_um_por_cotacao" UNIQUE("cotacao_id")
);--> statement-breakpoint
CREATE TABLE "pedido_evento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"pedido_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"descricao" text NOT NULL,
	"usuario_id" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "pedido_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"pedido_id" uuid NOT NULL,
	"solicitacao_id" uuid NOT NULL,
	"solicitacao_item_id" uuid NOT NULL,
	"ordem" integer NOT NULL,
	"descricao" text NOT NULL,
	"unidade" text NOT NULL,
	"quantidade" numeric(14, 4) NOT NULL,
	"preco_unitario_centavos" bigint NOT NULL,
	"total_centavos" bigint NOT NULL,
	CONSTRAINT "pedido_item_vinculo_unico" UNIQUE("empresa_id","pedido_id","id"),
	CONSTRAINT "pedido_item_sem_repeticao" UNIQUE("pedido_id","solicitacao_item_id")
);--> statement-breakpoint
CREATE TABLE "recebimento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"pedido_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"data_recebimento" date NOT NULL,
	"documento_referencia" text,
	"observacoes" text,
	"chave_idempotencia" text NOT NULL,
	"conteudo_hash" text NOT NULL,
	"registrado_por" text NOT NULL,
	"registrado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"estornado_por" text,
	"estornado_em" timestamp with time zone,
	"motivo_estorno" text,
	CONSTRAINT "recebimento_vinculo_unico" UNIQUE("empresa_id","pedido_id","id"),
	CONSTRAINT "recebimento_numero_unico" UNIQUE("pedido_id","numero"),
	CONSTRAINT "recebimento_chave_unica" UNIQUE("pedido_id","chave_idempotencia")
);--> statement-breakpoint
CREATE TABLE "recebimento_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"pedido_id" uuid NOT NULL,
	"recebimento_id" uuid NOT NULL,
	"pedido_item_id" uuid NOT NULL,
	"quantidade" numeric(14, 4) NOT NULL,
	CONSTRAINT "recebimento_item_sem_repeticao" UNIQUE("recebimento_id","pedido_item_id")
);--> statement-breakpoint
ALTER TABLE "cotacao" ADD CONSTRAINT "cotacao_vinculo_pedido_unico" UNIQUE("empresa_id","solicitacao_id","id","fornecedor_id");--> statement-breakpoint
ALTER TABLE "solicitacao_compra" ADD CONSTRAINT "solicitacao_vinculo_pedido_unico" UNIQUE("empresa_id","id","obra_id","orcamento_id");--> statement-breakpoint
ALTER TABLE "pedido_compra" ADD CONSTRAINT "pedido_compra_emitido_por_auth_user_id_fk" FOREIGN KEY ("emitido_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_compra" ADD CONSTRAINT "pedido_compra_cancelado_por_auth_user_id_fk" FOREIGN KEY ("cancelado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_compra" ADD CONSTRAINT "pedido_solicitacao_fk" FOREIGN KEY ("empresa_id","solicitacao_id","obra_id","orcamento_id") REFERENCES "public"."solicitacao_compra"("empresa_id","id","obra_id","orcamento_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_compra" ADD CONSTRAINT "pedido_cotacao_fk" FOREIGN KEY ("empresa_id","solicitacao_id","cotacao_id","fornecedor_id") REFERENCES "public"."cotacao"("empresa_id","solicitacao_id","id","fornecedor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_evento" ADD CONSTRAINT "pedido_evento_usuario_id_auth_user_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_evento" ADD CONSTRAINT "pedido_evento_pedido_fk" FOREIGN KEY ("empresa_id","pedido_id") REFERENCES "public"."pedido_compra"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_item" ADD CONSTRAINT "pedido_item_pedido_fk" FOREIGN KEY ("empresa_id","pedido_id","solicitacao_id") REFERENCES "public"."pedido_compra"("empresa_id","id","solicitacao_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_item" ADD CONSTRAINT "pedido_item_solicitacao_item_fk" FOREIGN KEY ("empresa_id","solicitacao_id","solicitacao_item_id") REFERENCES "public"."solicitacao_item"("empresa_id","solicitacao_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimento" ADD CONSTRAINT "recebimento_registrado_por_auth_user_id_fk" FOREIGN KEY ("registrado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimento" ADD CONSTRAINT "recebimento_estornado_por_auth_user_id_fk" FOREIGN KEY ("estornado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimento" ADD CONSTRAINT "recebimento_pedido_fk" FOREIGN KEY ("empresa_id","pedido_id") REFERENCES "public"."pedido_compra"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimento_item" ADD CONSTRAINT "recebimento_item_recebimento_fk" FOREIGN KEY ("empresa_id","pedido_id","recebimento_id") REFERENCES "public"."recebimento"("empresa_id","pedido_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimento_item" ADD CONSTRAINT "recebimento_item_pedido_item_fk" FOREIGN KEY ("empresa_id","pedido_id","pedido_item_id") REFERENCES "public"."pedido_item"("empresa_id","pedido_id","id") ON DELETE no action ON UPDATE no action;
