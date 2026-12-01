import { createClient } from "npm:@supabase/supabase-js@2.103.0";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false }
});

Deno.serve(async request => {
    const headers = { "cache-control": "no-store" };
    if (request.method !== "POST") {
        return Response.json({ error: "Method not allowed" }, { status: 405, headers: { ...headers, allow: "POST" } });
    }
    const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return Response.json({ error: "Authentication required" }, { status: 401, headers });
    const body = await request.json().catch(() => null);
    if (body?.confirm !== true) return Response.json({ error: "Confirmation required" }, { status: 400, headers });

    try {
        const { data, error } = await admin.auth.getUser(token);
        if (error && (!error.status || error.status >= 500)) throw error;
        if (error || !data.user) return Response.json({ error: "Authentication required" }, { status: 401, headers });
        const owner = data.user.id;

        const preparation = await admin.rpc("aiui_prepare_account_deletion", { p_user_id: owner });
        if (preparation.error) throw preparation.error;
        // Use the Storage API to remove the object bytes as well as its database row.
        const avatar = await admin.storage.from("aiui-avatars").remove([`${owner}/avatar.jpg`]);
        if (avatar.error) throw avatar.error;
        // The foreign keys on records and chunks cascade within the auth deletion.
        const deletion = await admin.auth.admin.deleteUser(owner);
        if (deletion.error && deletion.error.code !== "user_not_found") throw deletion.error;
        return Response.json({ deleted: true }, { headers });
    } catch (error) {
        console.error("Account deletion failed", error);
        return Response.json({ error: "Account deletion failed" }, { status: 500, headers });
    }
});
