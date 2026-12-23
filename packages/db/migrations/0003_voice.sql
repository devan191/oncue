CREATE TYPE "public"."voice_source" AS ENUM('recorded', 'meeting');--> statement-breakpoint
CREATE TYPE "public"."voice_status" AS ENUM('empty', 'queued', 'working', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "voice_clips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"source" "voice_source" NOT NULL,
	"line" integer,
	"meeting_id" uuid,
	"seconds" real NOT NULL,
	"quality" real DEFAULT 1 NOT NULL,
	"audio" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voices" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"agreed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "voice_status" DEFAULT 'empty' NOT NULL,
	"problem" text DEFAULT '' NOT NULL,
	"use_in_stand_in" boolean DEFAULT true NOT NULL,
	"learning" boolean DEFAULT false NOT NULL,
	"reference" "bytea",
	"print" real[],
	"sample" "bytea",
	"match" real,
	"version" integer DEFAULT 0 NOT NULL,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "voice_clips" ADD CONSTRAINT "voice_clips_user_id_voices_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."voices"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_clips" ADD CONSTRAINT "voice_clips_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voices" ADD CONSTRAINT "voices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "voice_clips_line_idx" ON "voice_clips" USING btree ("user_id","line");--> statement-breakpoint
CREATE INDEX "voice_clips_user_idx" ON "voice_clips" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "voices_status_idx" ON "voices" USING btree ("status");