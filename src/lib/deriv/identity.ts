import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import type { VerifiedDerivAccount } from "@/lib/deriv/accounts";

export class DerivIdentityError extends Error {}

/** Resolve trusted account identifiers atomically; identity strings never come from the browser. */
export async function resolveDerivIdentity(accounts: VerifiedDerivAccount[], preferredUserId?: string, issueSession = false) {
  if (!accounts.length) throw new DerivIdentityError("Deriv did not return an authorized trading account.");
  const admin = createAdminClient();
  const subjects = [...new Set(accounts.map(account => account.account_id))].sort();
  const { data: existing, error: identityReadError } = await admin.from("external_identities").select("provider_subject,user_id").eq("provider", "deriv").in("provider_subject", subjects);
  if (identityReadError) {
    console.error("deriv_identity_mapping_read_failed", { code: identityReadError.code });
    throw new DerivIdentityError("Deriv identity storage is unavailable. Check the production Supabase server key and migration state.");
  }
  const { data: linkedAccounts, error: brokerReadError } = await admin.from("broker_connections").select("account_id,user_id").eq("broker", "deriv").in("account_id", subjects);
  if (brokerReadError) {
    console.error("deriv_broker_mapping_read_failed", { code: brokerReadError.code });
    throw new DerivIdentityError("Deriv account storage is unavailable. Check the production Supabase server key and identity schema.");
  }
  const mappedUsers = [...new Set([...(existing ?? []).map(row => row.user_id as string), ...(linkedAccounts ?? []).map(row => row.user_id as string)])];
  if (mappedUsers.length > 1 || (preferredUserId && mappedUsers.some(id => id !== preferredUserId))) {
    throw new DerivIdentityError("These Deriv accounts are already linked to different PURINE AI users. Sign in to the linked account; identities were not merged.");
  }

  let candidateUserId: string | null = null;
  let userId = preferredUserId ?? mappedUsers[0] ?? "";
  let email: string | null = null;
  let tokenHash: string | null = null;
  let isNewIdentity = false;
  const primarySubject = subjects[0];
  const identityHash = createHash("sha256").update(`${process.env.DERIV_CLIENT_ID}:${primarySubject}`).digest("hex");
  if (!userId && issueSession) {
    email = `deriv-${identityHash}@identity.purine.invalid`;
    const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email, options: { data: { auth_provider: "deriv", deriv_identity_hash: identityHash, display_name: "Deriv trader" } } });
    if (error || !data.user?.id || !data.properties?.hashed_token) throw new DerivIdentityError("Could not create the PURINE AI account for this verified Deriv identity.");
    candidateUserId = data.user.id;
    userId = candidateUserId;
    tokenHash = data.properties.hashed_token;
    isNewIdentity = true;
  }
  if (!userId && !preferredUserId) throw new DerivIdentityError("The Deriv identity has no existing PURINE AI account.");

  const { data: resolvedUserId, error: resolveError } = await admin.rpc("resolve_deriv_identity", {
    p_provider_subjects: subjects,
    // Older installs may have a verified broker connection without a row in
    // external_identities. Treat that server-side mapping as the preferred
    // identity so the migration RPC can atomically backfill it.
    p_preferred_user_id: preferredUserId ?? mappedUsers[0] ?? null,
    p_candidate_user_id: candidateUserId,
  });
  if (resolveError || typeof resolvedUserId !== "string") {
    if (candidateUserId) await admin.auth.admin.deleteUser(candidateUserId);
    console.error("deriv_identity_mapping_rpc_failed", { code: resolveError?.code, message: resolveError?.message });
    if (resolveError?.code === "23505") throw new DerivIdentityError("This Deriv identity is already attached to another PURINE AI user. No account was reassigned.");
    throw new DerivIdentityError("Deriv identity mapping could not be completed. Try again shortly.");
  }
  if (candidateUserId && resolvedUserId !== candidateUserId) {
    await admin.auth.admin.deleteUser(candidateUserId);
    candidateUserId = null;
    tokenHash = null;
    isNewIdentity = false;
  }
  userId = resolvedUserId;

  const connectionRows = accounts.map(account => ({
    user_id: userId, broker: "deriv", account_id: account.account_id,
    account_type: account.account_type ?? account.type ?? (account.is_virtual ? "demo" : null),
    currency: account.currency ?? null, account_name: account.account_name ?? null,
    connection_status: "connected", last_verified_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }));
  const { error: brokerWriteError } = await admin.from("broker_connections").upsert(connectionRows, { onConflict: "broker,account_id", ignoreDuplicates: true });
  if (brokerWriteError) throw new DerivIdentityError("Could not save the verified Deriv accounts.");
  const { data: finalAccounts, error: verifyAccountError } = await admin.from("broker_connections").select("account_id,user_id").eq("broker", "deriv").in("account_id", subjects);
  if (verifyAccountError || subjects.some(subject => !(finalAccounts ?? []).some(row => row.account_id === subject && row.user_id === userId))) {
    throw new DerivIdentityError("A Deriv account is already connected to a different PURINE AI user. Sign-in was stopped.");
  }
  await admin.from("broker_connections").update({ connection_status: "connected", last_verified_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("broker", "deriv").eq("user_id", userId).in("account_id", subjects);

  if (issueSession) {
    const { data: authUser, error: authUserError } = await admin.auth.admin.getUserById(userId);
    if (authUserError) throw new DerivIdentityError("The linked PURINE AI user could not be recovered.");
    const isDerivOnlyUser = authUser.user?.email?.endsWith("@identity.purine.invalid") ?? false;
    if (isDerivOnlyUser) {
      const { data: profile, error: profileReadError } = await admin.from("user_profiles").select("display_name").eq("id", userId).maybeSingle();
      if (profileReadError) throw new DerivIdentityError("Could not load the PURINE AI profile.");
      const firstAccountName = accounts.find(account => account.account_id === primarySubject)?.account_name;
      const { error: profileError } = await admin.from("user_profiles").upsert({ id: userId, auth_provider: "deriv", display_name: profile?.display_name || firstAccountName?.slice(0, 80) || "Deriv trader", updated_at: new Date().toISOString() }, { onConflict: "id" });
    if (profileError) throw new DerivIdentityError("Could not finish the PURINE AI profile setup.");
    }
  }

  if (issueSession && !tokenHash) {
    const { data: authUser, error: authUserError } = await admin.auth.admin.getUserById(userId);
    if (authUserError || !authUser.user?.email) throw new DerivIdentityError("The linked PURINE AI user could not be recovered.");
    email = authUser.user.email;
    const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (linkError || !link.properties?.hashed_token) throw new DerivIdentityError("Could not issue a secure application session for this Deriv identity.");
    tokenHash = link.properties.hashed_token;
  }
  return { userId, tokenHash, isNewIdentity };
}
