import { AuthCard } from "@/components/auth/auth-card";
export const dynamic = "force-dynamic";
export default async function SignupPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const query = await searchParams;
  return <AuthCard mode="signup" error={query.error}/>;
}
