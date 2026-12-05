import { AuthCard } from "@/components/auth/auth-card";
export const dynamic = "force-dynamic";
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; message?: string }> }) {
  const query = await searchParams;
  return <AuthCard mode="login" error={query.error} message={query.message}/>;
}
