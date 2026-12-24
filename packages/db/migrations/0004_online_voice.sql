CREATE TABLE "voice_makers" (
	"maker" text PRIMARY KEY NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "voices" ADD COLUMN "reference_words" text;--> statement-breakpoint
ALTER TABLE "voices" ADD COLUMN "online_agreed_at" timestamp with time zone;