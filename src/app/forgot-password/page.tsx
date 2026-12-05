import { AuthCard } from "@/components/auth/auth-card";
export const dynamic = "force-dynamic";
export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ error?: string; message?: string }> }) {
  const query = await searchParams;
  return <AuthCard mode="forgot" error={query.error} message={query.message}/>;
}
