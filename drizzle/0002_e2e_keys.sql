CREATE TABLE "user_keys" (
	"user_id" uuid NOT NULL,
	"key_id" text NOT NULL,
	"encryption_key" text NOT NULL,
	"signing_key" text NOT NULL,
	"backup" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "user_keys_user_id_key_id_pk" PRIMARY KEY("user_id","key_id")
);
--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "messages_body_length";--> statement-breakpoint
ALTER TABLE "messages" ALTER COLUMN "body" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "envelope" jsonb;--> statement-breakpoint
ALTER TABLE "user_keys" ADD CONSTRAINT "user_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_keys_current_idx" ON "user_keys" USING btree ("user_id") WHERE "user_keys"."retired_at" is null;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_content" CHECK (("messages"."envelope" is not null and "messages"."body" is null) or ("messages"."envelope" is null and char_length("messages"."body") between 1 and 4000));