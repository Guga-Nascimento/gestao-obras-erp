CREATE TYPE "public"."natureza_documento" AS ENUM('PAGAR', 'RECEBER');--> statement-breakpoint
CREATE TYPE "public"."tipo_conta" AS ENUM('BANCO', 'CAIXA');--> statement-breakpoint
CREATE TABLE "baixa" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"documento_id" uuid NOT NULL,
	"parcela_id" uuid NOT NULL,
	"conta_id" uuid NOT NULL,
	"data_baixa" date NOT NULL,
	"valor_centavos" bigint NOT NULL,
	"observacao" text,
	"chave_idempotencia" text NOT NULL,
	"conteudo_hash" text NOT NULL,
	"registrado_por" text NOT NULL,
	"registrado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"estornado_por" text,
	"estornado_em" timestamp with time zone,
	"motivo_estorno" text,
	CONSTRAINT "baixa_chave_unica" UNIQUE("empresa_id","chave_idempotencia")
);--> statement-breakpoint
CREATE TABLE "conta_financeira" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"tipo" "tipo_conta" NOT NULL,
	"saldo_inicial_centavos" bigint NOT NULL,
	"data_abertura" date NOT NULL,
	"ativo" boolean DEFAULT true NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"atualizado_por" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conta_empresa_id_id_unico" UNIQUE("empresa_id","id")
);--> statement-breakpoint
CREATE TABLE "documento_financeiro" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"natureza" "natureza_documento" NOT NULL,
	"parceiro_id" uuid NOT NULL,
	"obra_id" uuid,
	"pedido_id" uuid,
	"numero" integer NOT NULL,
	"descricao" text NOT NULL,
	"data_emissao" date NOT NULL,
	"competencia" date NOT NULL,
	"valor_principal_centavos" bigint NOT NULL,
	"chave_idempotencia" text NOT NULL,
	"conteudo_hash" text NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"criado_por" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelado_por" text,
	"cancelado_em" timestamp with time zone,
	"motivo_cancelamento" text,
	CONSTRAINT "documento_empresa_id_id_unico" UNIQUE("empresa_id","id"),
	CONSTRAINT "documento_numero_unico" UNIQUE("empresa_id","numero"),
	CONSTRAINT "documento_chave_unica" UNIQUE("empresa_id","chave_idempotencia")
);--> statement-breakpoint
CREATE TABLE "financeiro_evento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"documento_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"descricao" text NOT NULL,
	"usuario_id" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "parcela" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid NOT NULL,
	"documento_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"vencimento" date NOT NULL,
	"valor_centavos" bigint NOT NULL,
	CONSTRAINT "parcela_vinculo_unico" UNIQUE("empresa_id","documento_id","id"),
	CONSTRAINT "parcela_numero_unico" UNIQUE("documento_id","numero")
);--> statement-breakpoint
ALTER TABLE "parceiro" ADD COLUMN "eh_cliente" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pedido_compra" ADD CONSTRAINT "pedido_vinculo_financeiro_unico" UNIQUE("empresa_id","id","obra_id","fornecedor_id");--> statement-breakpoint
ALTER TABLE "baixa" ADD CONSTRAINT "baixa_registrado_por_auth_user_id_fk" FOREIGN KEY ("registrado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baixa" ADD CONSTRAINT "baixa_estornado_por_auth_user_id_fk" FOREIGN KEY ("estornado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baixa" ADD CONSTRAINT "baixa_parcela_fk" FOREIGN KEY ("empresa_id","documento_id","parcela_id") REFERENCES "public"."parcela"("empresa_id","documento_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baixa" ADD CONSTRAINT "baixa_conta_fk" FOREIGN KEY ("empresa_id","conta_id") REFERENCES "public"."conta_financeira"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conta_financeira" ADD CONSTRAINT "conta_financeira_empresa_id_empresa_id_fk" FOREIGN KEY ("empresa_id") REFERENCES "public"."empresa"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conta_financeira" ADD CONSTRAINT "conta_financeira_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conta_financeira" ADD CONSTRAINT "conta_financeira_atualizado_por_auth_user_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_financeiro_criado_por_auth_user_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_financeiro_cancelado_por_auth_user_id_fk" FOREIGN KEY ("cancelado_por") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_parceiro_fk" FOREIGN KEY ("empresa_id","parceiro_id") REFERENCES "public"."parceiro"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_obra_fk" FOREIGN KEY ("empresa_id","obra_id") REFERENCES "public"."obra"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_pedido_fk" FOREIGN KEY ("empresa_id","pedido_id","obra_id","parceiro_id") REFERENCES "public"."pedido_compra"("empresa_id","id","obra_id","fornecedor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financeiro_evento" ADD CONSTRAINT "financeiro_evento_usuario_id_auth_user_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financeiro_evento" ADD CONSTRAINT "financeiro_evento_documento_fk" FOREIGN KEY ("empresa_id","documento_id") REFERENCES "public"."documento_financeiro"("empresa_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parcela" ADD CONSTRAINT "parcela_documento_fk" FOREIGN KEY ("empresa_id","documento_id") REFERENCES "public"."documento_financeiro"("empresa_id","id") ON DELETE no action ON UPDATE no action;
