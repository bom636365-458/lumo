// 딕테이션 플레이어 서버 함수 (Supabase Edge Function: dictation)
// - 비밀번호(DICTATION_PASSWORD)가 맞으면 비공개 저장공간(dictation 버킷)의
//   음원 목록과 6시간짜리 임시 재생 주소, 저장된 문장 구간을 돌려준다.
// - 관리자 비밀번호(DICTATION_ADMIN_PASSWORD)면 문장 구간·페이지를 저장할 수 있다.
import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "dictation";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function listAll(prefix = ""): Promise<string[]> {
  const out: string[] = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await sb.storage.from(BUCKET).list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw error;
    for (const f of data) {
      const path = prefix ? `${prefix}/${f.name}` : f.name;
      if (f.id === null) out.push(...await listAll(path)); // 폴더
      else if (/\.(mp3|m4a|wav|ogg)$/i.test(f.name)) out.push(path);
    }
    if (data.length < 1000) break;
    offset += 1000;
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let body: any = {};
  try { body = await req.json(); } catch { /* 빈 요청 */ }
  const pw = String(body.password || "");
  const child = Deno.env.get("DICTATION_PASSWORD") || "";
  const admin = Deno.env.get("DICTATION_ADMIN_PASSWORD") || "";
  const isAdmin = !!admin && pw === admin;
  if (!isAdmin && !(child && pw === child)) {
    await new Promise((r) => setTimeout(r, 800)); // 막 찍어보기 늦추기
    return json({ error: "비밀번호가 맞지 않아요" }, 401);
  }

  if (body.action === "save") {
    if (!isAdmin) return json({ error: "관리자 비밀번호가 필요해요" }, 403);
    const { id, segs, page } = body;
    if (typeof id !== "string") return json({ error: "id 없음" }, 400);
    const row: Record<string, unknown> = { id, updated_at: new Date().toISOString() };
    if (Array.isArray(segs)) row.segs = segs;
    if (typeof page === "string") row.page = page;
    const { error } = await sb.from("dictation_tracks").upsert(row);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // 목록 + 임시 주소
  const paths = await listAll();
  const { data: rows } = await sb.from("dictation_tracks").select("id, page, segs");
  const meta = new Map((rows || []).map((r: any) => [r.id, r]));
  const signed: Record<string, string> = {};
  for (let i = 0; i < paths.length; i += 100) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(paths.slice(i, i + 100), 6 * 3600);
    if (error) return json({ error: error.message }, 500);
    for (const d of data) if (d.signedUrl) signed[d.path!] = d.signedUrl;
  }
  const tracks = paths.map((p) => ({
    id: p,
    name: p.split("/").pop(),
    url: signed[p],
    page: (meta.get(p) as any)?.page || "",
    segs: (meta.get(p) as any)?.segs || null,
  }));
  return json({ admin: isAdmin, tracks });
});
