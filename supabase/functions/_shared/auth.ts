import { createClient, type User } from "npm:@supabase/supabase-js@2";

export async function getAuthenticatedUser(request: Request): Promise<User | null> {
  const authorization = request.headers.get("Authorization");
  if (!authorization) return null;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authorization } } },
  );
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error) return null;
  return user;
}

export function createAdminClient() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
}
