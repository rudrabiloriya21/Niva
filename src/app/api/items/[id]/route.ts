import { NextResponse } from "next/server";
import { SIGNED_URL_TTL_SECONDS, STORAGE_BUCKET } from "@/lib/constants";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid item ID." }, { status: 400 });
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: item } = await supabase
    .from("items")
    .select(
      "id, title, source_type, status, mime_type, file_size_bytes, image_width, image_height, storage_path, raw_text, error_code, error_message, captured_at, created_at"
    )
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const [{ data: extracted }, { data: actions }] = await Promise.all([
    supabase
      .from("extracted_data")
      .select("*")
      .eq("item_id", id)
      .eq("user_id", user.id)
      .maybeSingle(),
    supabase
      .from("actions")
      .select("*")
      .eq("source_item_id", id)
      .eq("user_id", user.id)
      .order("created_at", { ascending: true }),
  ]);

  let signedUrl: string | null = null;
  if (item.storage_path) {
    const { data: signed } = await supabase.storage
      .from(STORAGE_BUCKET)
      .createSignedUrl(item.storage_path, SIGNED_URL_TTL_SECONDS);
    signedUrl = signed?.signedUrl ?? null;
  }

  return NextResponse.json({
    item,
    extracted: extracted ?? null,
    actions: actions ?? [],
    signedUrl,
  });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid item ID." }, { status: 400 });
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: item } = await supabase
    .from("items")
    .select("id, storage_path")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Delete Storage object first so DB deletion cannot silently orphan private files
  if (item.storage_path) {
    const { error: rmError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .remove([item.storage_path]);
    if (rmError) {
      return NextResponse.json(
        { error: "Could not remove stored image. Please try again." },
        { status: 500 }
      );
    }
  }

  const { error: delError } = await supabase
    .from("items")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id);

  if (delError) {
    return NextResponse.json({ error: "Could not delete item." }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
